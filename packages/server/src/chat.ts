import { randomUUID } from "node:crypto";
import {
  AppError,
  CONCISE_COT_DIRECTIVE,
  S1_WAIT_PROMPT,
  analyzeThinkingStream,
  classifyCognitiveEffort,
  isAbortError,
  sanitizePromptForThinkingModel,
  shouldForceWaitBudget,
  type ChatMessage,
  type ChatRequest,
  type ChatStreamEvent,
  type CognitiveEffort,
  type ConversationId,
  type IntelligenceReceipt,
  type PalCallSummary,
  type SendMessageBody,
  type StoredMessage,
  type ToolCall,
  type UsageStats,
} from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import type { ProfileRegistry } from "./profiles.ts";
import { academicDirective, checkIeeeCitations, citationErrors, citationRepairPrompt, numberSources } from "./academic.ts";
import { PAL_TOOLS, executePalCall, verifyFencedCodeBlocks } from "./pal.ts";
import { findStockPhrases, voiceDirective } from "./voice.ts";
import type { VoiceService } from "./voice-service.ts";
import {
  UNTRUSTED_CONTEXT_NOTE,
  buildActiveWindowHistory,
  neutralizeTags,
  splitForDivideAndConquer,
  type RagQueryResult,
  type RagService,
} from "./rag.ts";
import type { EngineScheduler } from "./scheduler.ts";
import type { Store } from "./store.ts";
import {
  emptyUsageTotals,
  messagesContent,
  noopTracer,
  spanErrorFrom,
  startToolSpan,
  startWorkflowSpan,
  traceInference,
  usageAttributes,
  type Tracer,
} from "./telemetry.ts";

const KEEP_ALIVE = "15m";
/** Wall-clock cap for one reply (research 4.4: per-call timeouts). */
const REPLY_TIMEOUT_MS = 10 * 60_000;
const CHARS_PER_TOKEN = 3.5;
const PERSIST_EVERY_MS = 1_000;
/** Sampling from [MI] p.12. */
const MAX_PAL_ROUNDS = 3;

const SYSTEM_PROMPT =
  "You are a helpful assistant running locally on the user's own computer. Be direct and concise. Use Markdown for code and lists.";

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Keeps the newest messages that fit in about 70% of the context window, leaving room for the reply,
 * so requests never fail with a context-length error.
 */
export function fitHistory(history: readonly StoredMessage[], numCtx: number): ChatMessage[] {
  const budget = Math.floor(numCtx * 0.7) - estimateTokens(SYSTEM_PROMPT);
  const picked: ChatMessage[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (!m || m.status === "error" || (m.role === "assistant" && m.content.trim() === "")) continue;
    const cost = estimateTokens(m.content) + 4;
    if (used + cost > budget && picked.length > 0) break;
    used += cost;
    picked.unshift({ role: m.role, content: m.content });
  }
  return [{ role: "system", content: SYSTEM_PROMPT }, ...picked];
}

export function titleFrom(content: string): string {
  const firstLine = content.trim().split(/\r?\n/)[0] ?? "";
  // Cut by code point, not UTF-16 unit, so an emoji at the boundary is never split into a lone surrogate.
  const chars = Array.from(firstLine);
  return chars.length > 60 ? `${chars.slice(0, 57).join("").trimEnd()}…` : firstLine || "New conversation";
}

export interface ChatService {
  send(conversationId: ConversationId, body: SendMessageBody, emit: (event: ChatStreamEvent) => void, signal: AbortSignal): Promise<void>;
}

function mergeUsage(prev: UsageStats | null, next: UsageStats): UsageStats {
  if (!prev) return next;
  return {
    ...(prev.promptTokens !== undefined || next.promptTokens !== undefined
      ? { promptTokens: (prev.promptTokens ?? 0) + (next.promptTokens ?? 0) }
      : {}),
    ...(prev.completionTokens !== undefined || next.completionTokens !== undefined
      ? { completionTokens: (prev.completionTokens ?? 0) + (next.completionTokens ?? 0) }
      : {}),
    ...(next.tokensPerSecond !== undefined
      ? { tokensPerSecond: next.tokensPerSecond }
      : prev.tokensPerSecond !== undefined
        ? { tokensPerSecond: prev.tokensPerSecond }
        : {}),
    ...(next.prefillTokensPerSecond !== undefined
      ? { prefillTokensPerSecond: next.prefillTokensPerSecond }
      : prev.prefillTokensPerSecond !== undefined
        ? { prefillTokensPerSecond: prev.prefillTokensPerSecond }
        : {}),
    ...(next.loadDurationMs !== undefined
      ? { loadDurationMs: next.loadDurationMs }
      : prev.loadDurationMs !== undefined
        ? { loadDurationMs: prev.loadDurationMs }
        : {}),
    ...(prev.totalDurationMs !== undefined || next.totalDurationMs !== undefined
      ? { totalDurationMs: (prev.totalDurationMs ?? 0) + (next.totalDurationMs ?? 0) }
      : {}),
    ...(prev.truncated || next.truncated ? { truncated: true } : {}),
  };
}

export function createChatService(deps: {
  store: Store;
  engines: EnginesService;
  scheduler: EngineScheduler;
  rag?: RagService;
  profiles?: ProfileRegistry;
  log: Logger;
  /** OTel GenAI spans (telemetry.ts); off when omitted. */
  tracer?: Tracer;
  /** Sensitive workspaces never export content in traces. Unknown (omitted) counts as sensitive. */
  isSensitiveWorkspace?: (workspaceId: string) => boolean;
  /** The user's writing voice, applied when a message asks for "My voice". */
  voice?: VoiceService;
}): ChatService {
  return {
    async send(conversationId, body, emit, clientSignal) {
      const correlationId = randomUUID();
      const log = deps.log.child({ correlationId, conversationId });
      const conversation = deps.store.getConversation(conversationId);
      if (!conversation) throw new AppError("not_found", "That conversation doesn't exist (it may have been deleted).");
      const provider = deps.engines.provider(body.provider);
      if (!provider) throw new AppError("validation_failed", `Unknown engine "${body.provider}".`);

      const storedUserContent = body.attachment
        ? `${body.content}\n\n[Attached: ${body.attachment.name} (${body.attachment.content.length.toLocaleString("en-US")} chars)]`
        : body.content;

      const isFirstMessage = deps.store.listMessages(conversationId).length === 0;
      const userMessage = deps.store.insertMessage({
        conversationId,
        role: "user",
        content: storedUserContent,
        status: "complete",
        provider: null,
        model: null,
      });
      if (isFirstMessage && conversation.title === "New conversation") {
        deps.store.renameConversation(conversationId, titleFrom(body.content));
      }
      const assistant = deps.store.insertMessage({
        conversationId,
        role: "assistant",
        content: "",
        status: "streaming",
        provider: body.provider,
        model: body.model,
      });
      emit({ type: "accepted", userMessage, assistantMessageId: assistant.id });

      const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(REPLY_TIMEOUT_MS)]);
      let content = "";
      let thinking = "";
      let usage: UsageStats | null = null;
      let receipt: IntelligenceReceipt | null = null;
      let lastPersist = Date.now();
      const started = Date.now();

      // Telemetry: one invoke_workflow span per turn (it also covers queue wait), inference + tool spans beneath it.
      const tracer = deps.tracer ?? noopTracer;
      const sensitive = body.workspaceId ? (deps.isSensitiveWorkspace?.(body.workspaceId) ?? true) : false;
      const turnSpan = startWorkflowSpan(
        tracer,
        { name: "chat_turn", conversationId, model: body.model, sensitive },
        { "co.correlation_id": correlationId, "co.provider": body.provider, "co.sensitive": sensitive },
      );
      turnSpan.setContent({ "gen_ai.input.messages": messagesContent([{ role: "user", content: body.content }]) });
      const turnUsage = emptyUsageTotals();
      let queueMs = 0;
      let toolMs = 0;
      let turnFailure: { type: string; message?: string } | undefined;
      const traced = (purpose: string) => (request: ChatRequest, callSignal: AbortSignal) =>
        traceInference(tracer, { provider: body.provider, parent: turnSpan, conversationId, purpose, totals: turnUsage }, request, provider.chat(request, callSignal));

      const finish = (status: "complete" | "aborted" | "error", error: string | null) => {
        turnSpan.setAttributes({
          ...usageAttributes(turnUsage),
          "co.status": status,
          "co.queue_ms": Math.round(queueMs),
          "co.tool_ms": Math.round(toolMs),
          "co.inference_calls": turnUsage.calls,
          ...(receipt
            ? {
                "co.effort.requested": receipt.effortRequested,
                "co.effort.resolved": receipt.effortResolved,
                "co.pal_calls": receipt.palCalls?.length ?? 0,
                ...(receipt.rag ? { "co.rag.mode": receipt.rag.mode, "co.rag.crag_status": receipt.rag.cragStatus, "co.rag.retrieved": receipt.rag.retrieved } : {}),
                ...(receipt.oscillationStopped ? { "co.oscillation_stopped": true } : {}),
                ...(receipt.budgetForcedCount ? { "co.budget_forced_count": receipt.budgetForcedCount } : {}),
                ...(receipt.codeVerification ? { "co.code_verification.repaired": receipt.codeVerification.repaired } : {}),
                ...(receipt.profile ? { "co.profile": receipt.profile } : {}),
              }
            : {}),
        });
        if (content) turnSpan.setContent({ "gen_ai.output.messages": messagesContent([{ role: "assistant", content }]) });
        turnSpan.end(status === "error" ? (turnFailure ?? { type: "_OTHER" }) : undefined);
        const message = deps.store.updateMessage(assistant.id, {
          content,
          thinking: thinking || null,
          status,
          usage,
          error,
          receipt,
        });
        log.info("chat_reply_finished", { status, provider: body.provider, model: body.model, durationMs: Date.now() - started, usage });
        return message;
      };

      try {
        await deps.scheduler.enqueue(
          body.provider,
          body.model,
          async ({ queueMs: waited }) => {
            queueMs = waited;
            emit({ type: "started" });
            const caps = provider.capabilities(body.model);
            const modelInfo = deps.engines.modelInfo(body.provider, body.model);
            const numCtx = body.numCtx ?? deps.engines.defaultNumCtx(body.provider, body.model);
            const rulerSafeCtx = modelInfo?.rulerEffectiveCtx ?? Math.min(numCtx, 16_384);

            const swapMs = deps.engines.estimateSwapMs(body.provider, body.model);
            if (swapMs > 0) {
              const warning = await deps.engines.memoryWarning(body.provider, body.model, signal).catch(() => null);
              if (warning) {
                log.warn("vram_overflow_predicted", { model: body.model });
                emit({ type: "notice", code: "vram_overflow", message: warning });
              }
            }
            if (swapMs > 0) deps.engines.setSwap({ provider: body.provider, to: body.model, estMs: swapMs, startedAt: new Date().toISOString() });

            // 1. Resolve cognitive effort (respecting legacy boolean `think` if `effort` was omitted).
            const requestedEffort: CognitiveEffort =
              body.effort ?? (body.think === true ? "deep" : body.think === false ? "instant" : "auto");
            const effortDecision = classifyCognitiveEffort(
              body.content,
              requestedEffort,
              caps.thinking,
              Boolean(caps.thinkLevels),
            );
            const thinkingActive = Boolean(effortDecision.thinkParam);
            const sanitized = sanitizePromptForThinkingModel(body.content, thinkingActive);

            // 2. Optional Workspace 5-Stage Hybrid RAG retrieval.
            let ragResult: RagQueryResult | null = null;
            if (body.workspaceId && deps.rag) {
              ragResult = await deps.rag.retrieve(body.workspaceId, sanitized.text, signal).catch((err: unknown) => {
                // Answer without grounding, but say so: a silent miss looks exactly like "no relevant files".
                if (!signal.aborted) {
                  log.warn("rag_retrieve_failed", { err, workspaceId: body.workspaceId });
                  emit({ type: "notice", code: "rag_failed", message: "Workspace search failed, so this answer isn't grounded in your files. Re-index the workspace if it keeps happening." });
                }
                return null;
              });
              if (ragResult) {
                emit({
                  type: "rag",
                  mode: ragResult.mode,
                  cragStatus: ragResult.cragStatus,
                  citations: [...ragResult.citations],
                });
              }
            }

            // 3. Optional Divide-and-Conquer (D&C) chunk extraction for oversized attachments ([MI] p.12).
            let attachmentContext = "";
            let dncChunkCount: number | undefined;
            if (body.attachment) {
              const chunks = splitForDivideAndConquer(body.attachment.content);
              if (chunks.length === 1) {
                attachmentContext = `\n\n${UNTRUSTED_CONTEXT_NOTE}<attached_document name="${neutralizeTags(body.attachment.name).replace(/"/g, "'")}">\n${neutralizeTags(chunks[0] ?? "")}\n</attached_document>`;
              } else {
                dncChunkCount = chunks.length;
                const extractedFacts: string[] = [];
                for (let idx = 0; idx < chunks.length; idx++) {
                  let chunkText = "";
                  for await (const ev of traced("extract")(
                    {
                      model: body.model,
                      messages: [
                        {
                          role: "system",
                          content:
                            "Extract only exact facts, numbers, quotes, and identifiers from this document chunk that help answer the user's question. If nothing in the chunk is relevant, reply NONE.",
                        },
                        {
                          role: "user",
                          content: `Question: ${sanitized.text}\n\nChunk ${idx + 1}/${chunks.length} of ${body.attachment.name}:\n${chunks[idx]}`,
                        },
                      ],
                      numCtx: Math.min(numCtx, 8_192),
                      keepAlive: KEEP_ALIVE,
                      ...(caps.thinking ? { think: false } : {}),
                      maxTokens: 600,
                    },
                    signal,
                  )) {
                    if (swapMs > 0) deps.engines.setSwap(null);
                    if (ev.type === "text") chunkText += ev.delta;
                    else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                  }
                  const cleaned = chunkText.trim();
                  if (cleaned && cleaned.toUpperCase() !== "NONE") {
                    extractedFacts.push(`[Chunk ${idx + 1}/${chunks.length}]: ${cleaned}`);
                  }
                }
                attachmentContext = `\n\n<divide_and_conquer_evidence document="${body.attachment.name}" chunks="${chunks.length}">\n${extractedFacts.join("\n\n") || "No directly matching facts extracted across chunks."}\n</divide_and_conquer_evidence>`;
              }
            }

            // Academic mode: number the sources the model is shown, so its citations can be checked afterwards.
            const academic =
              body.writingMode === "academic_ieee"
                ? numberSources(
                    ragResult?.passages ?? [],
                    body.attachment ? { name: body.attachment.name, content: body.attachment.content, pagesKnown: dncChunkCount === undefined } : undefined,
                  )
                : null;

            // My voice: the user's measured style, or a plain notice when they haven't added samples yet.
            const voiceProfile = body.writingMode === "my_voice" ? (deps.voice?.profile() ?? null) : null;
            if (body.writingMode === "my_voice" && !voiceProfile) {
              emit({ type: "notice", code: "voice_missing", message: "Add samples of your writing under Your voice so replies can match it. This reply avoids stock phrasing but isn't in your voice yet." });
            }

            // 4. Build active RULER window history & update episodic Conversation Ledger if turns rolled off.
            const palActive = caps.tools && (body.enablePal === true || (body.enablePal !== false && effortDecision.suggestPal));
            const sysParts = [SYSTEM_PROMPT];
            if (academic) sysParts.push(academicDirective(academic.sources));
            if (voiceProfile) sysParts.push(voiceDirective(voiceProfile));
            if (effortDecision.applyConciseCot) sysParts.push(CONCISE_COT_DIRECTIVE);
            if (palActive) {
              sysParts.push(
                "You have deterministic local compute tools (`compute_js`, `compute_sql`). Use them for calculations, date math, aggregations, or data queries rather than guessing in your head.",
              );
            }
            const priorStored = deps.store.listMessages(conversationId).filter((m) => m.id !== assistant.id);
            const windowHistory = buildActiveWindowHistory(
              priorStored,
              sysParts.join(" "),
              numCtx,
              rulerSafeCtx,
              conversation.ledger,
            );
            if (windowHistory.evicted.length > 0 && windowHistory.nextLedger) {
              deps.store.updateConversationLedger(conversationId, windowHistory.nextLedger);
            }

            const workingMessages: ChatMessage[] = [...windowHistory.messages];
            const lastIdx = workingMessages.length - 1;
            if (lastIdx >= 1 && workingMessages[lastIdx]?.role === "user") {
              // In academic mode the passages carry their exact citation labels instead of [file:L] spans.
              const contextBlock = academic ? academic.passagesBlock : (ragResult?.contextBlock ?? "");
              const ragPrefix = contextBlock ? `${contextBlock}\n\n` : "";
              workingMessages[lastIdx] = {
                role: "user",
                content: `${ragPrefix}${sanitized.text}${attachmentContext}`,
              };
            }

            const palCalls: PalCallSummary[] = [];
            let oscillationStopped = false;
            let oscillationReason: string | undefined;
            let budgetForcedCount = 0;

            log.info("chat_request_started", {
              provider: body.provider,
              model: body.model,
              numCtx,
              effort: effortDecision.resolved,
              palActive,
              messages: workingMessages.length,
              swapMs,
            });

            try {
              // 5. Main generation loop (supports PAL tool rounds, live oscillation early-exit, and s1 budget forcing).
              for (let round = 0; round <= (palActive ? MAX_PAL_ROUNDS : 0); round++) {
                const streamControl = new AbortController();
                const callSignal = AbortSignal.any([signal, streamControl.signal]);
                let earlyExitTriggered = false;
                let forceWaitTriggered = false;
                const roundToolCalls: ToolCall[] = [];
                let roundText = "";

                const effectiveThink =
                  body.effort === undefined && body.think !== undefined
                    ? (caps.thinking ? body.think : undefined)
                    : effortDecision.thinkParam;

                try {
                  for await (const ev of traced("main")(
                    {
                      model: body.model,
                      messages: workingMessages,
                      numCtx,
                      keepAlive: KEEP_ALIVE,
                      ...(palActive && round < MAX_PAL_ROUNDS ? { tools: PAL_TOOLS } : {}),
                      ...(effectiveThink !== undefined ? { think: effectiveThink } : {}),
                      ...(effortDecision.maxOutputTokens !== undefined ? { maxTokens: effortDecision.maxOutputTokens } : {}),
                    },
                    callSignal,
                  )) {
                    if (swapMs > 0) deps.engines.setSwap(null);
                    if (ev.type === "thinking") {
                      thinking += ev.delta;
                      emit({ type: "thinking", delta: ev.delta });
                      if (effortDecision.thinkingBudgetTokens > 0) {
                        const verdict = analyzeThinkingStream(thinking, effortDecision.thinkingBudgetTokens);
                        if (verdict.shouldEarlyExit) {
                          earlyExitTriggered = true;
                          oscillationStopped = true;
                          oscillationReason = verdict.reason ?? "Thinking budget reached";
                          streamControl.abort();
                          break;
                        }
                      }
                    } else if (ev.type === "text") {
                      // s1 Budget Forcing ([MI] p.15): intercept premature </think> transition before any text streams.
                      if (
                        roundText === "" &&
                        content === "" &&
                        body.effort !== undefined &&
                        shouldForceWaitBudget(effortDecision.resolved, thinking, budgetForcedCount)
                      ) {
                        forceWaitTriggered = true;
                        budgetForcedCount++;
                        streamControl.abort();
                        break;
                      }
                      roundText += ev.delta;
                      content += ev.delta;
                      emit({ type: "text", delta: ev.delta });
                    } else if (ev.type === "toolCall") {
                      roundToolCalls.push(ev.call);
                    } else if (ev.type === "usage") {
                      usage = mergeUsage(usage, ev.usage);
                      if (ev.usage.loadDurationMs !== undefined) deps.engines.recordLoad(body.provider, body.model, ev.usage.loadDurationMs);
                      if (ev.usage.prefillTokensPerSecond !== undefined) {
                        deps.engines.recordPrefillSpeed(body.provider, body.model, ev.usage.prefillTokensPerSecond);
                      }
                      if (roundToolCalls.length === 0) emit({ type: "usage", usage });
                    } else if (ev.type === "done" && ev.reason === "length") {
                      usage = mergeUsage(usage, { truncated: true });
                    }

                    if (Date.now() - lastPersist > PERSIST_EVERY_MS) {
                      deps.store.updateMessage(assistant.id, { content, thinking: thinking || null });
                      lastPersist = Date.now();
                    }
                  }
                } catch (err) {
                  if (!earlyExitTriggered && !forceWaitTriggered) throw err;
                }

                // Handle s1 decode-time "Wait" budget forcing continuation.
                if (forceWaitTriggered && !signal.aborted) {
                  const waitNote = `\n\n${S1_WAIT_PROMPT}\n`;
                  thinking += waitNote;
                  emit({ type: "thinking", delta: waitNote });
                  workingMessages.push({
                    role: "assistant",
                    content: "",
                    thinking,
                  });
                  workingMessages.push({
                    role: "user",
                    content: `${S1_WAIT_PROMPT} Now complete your verification and give the final answer.`,
                  });
                  continue;
                }

                // Handle live overthinking/oscillation early-exit finalization pass (/no_think).
                if (earlyExitTriggered && !signal.aborted) {
                  const finalizeMessages: ChatMessage[] = [
                    ...workingMessages,
                    {
                      role: "user",
                      content: `Based on your reasoning notes so far:\n<reasoning_notes>\n${thinking.slice(-4_000)}\n</reasoning_notes>\nCommit directly to the cleanest final answer without further second-guessing.`,
                    },
                  ];
                  for await (const ev of traced("finalize")(
                    {
                      model: body.model,
                      messages: finalizeMessages,
                      numCtx,
                      keepAlive: KEEP_ALIVE,
                      ...(caps.thinking ? { think: false } : {}),
                      maxTokens: 2_048,
                    },
                    signal,
                  )) {
                    if (ev.type === "text") {
                      content += ev.delta;
                      emit({ type: "text", delta: ev.delta });
                    } else if (ev.type === "usage") {
                      usage = mergeUsage(usage, ev.usage);
                      emit({ type: "usage", usage });
                    }
                  }
                  break;
                }

                // Execute deterministic PAL tool calls if requested by the model.
                if (palActive && roundToolCalls.length > 0) {
                  workingMessages.push({ role: "assistant", content: roundText, toolCalls: roundToolCalls });
                  for (const tc of roundToolCalls) {
                    const toolSpan = startToolSpan(tracer, { name: tc.name, callId: tc.id, parent: turnSpan, conversationId });
                    toolSpan.setContent({ "gen_ai.tool.call.arguments": JSON.stringify(tc.arguments) });
                    const toolStarted = performance.now();
                    const palRes = await executePalCall(tc.name, tc.arguments, signal)
                      .catch((err: unknown) => {
                        toolSpan.end(spanErrorFrom(err));
                        throw err;
                      })
                      .finally(() => {
                        toolMs += performance.now() - toolStarted;
                      });
                    toolSpan.setContent({ "gen_ai.tool.call.result": palRes.toolResultText });
                    // No summary = the call never ran (unknown tool or arguments that failed validation).
                    toolSpan.end(palRes.summary ? undefined : { type: "invalid_tool_call" });
                    if (palRes.summary) {
                      palCalls.push(palRes.summary);
                      emit({ type: "pal", call: palRes.summary });
                    }
                    workingMessages.push({
                      role: "tool",
                      content: `<tool_output name="${tc.name}">\n${palRes.toolResultText}\n</tool_output>`,
                      toolCallId: tc.id,
                      toolName: tc.name,
                    });
                  }
                  continue;
                }

                break;
              }

              // 6. Extrinsic deterministic code/JSON/SQL block verifier & 1-pass compiler repair ([MI] p.14).
              let codeVerification: IntelligenceReceipt["codeVerification"];
              if (content.includes("```")) {
                const initialCheck = await verifyFencedCodeBlocks(content, signal);
                if (initialCheck.checkedBlocks > 0) {
                  if (initialCheck.errors.length > 0 && (body.verifyCode === true || effortDecision.resolved === "deep")) {
                    const errSummary = initialCheck.errors.map((e) => `${e.lang} block #${e.blockIndex}: ${e.message}`).join("; ");
                    emit({ type: "verification", status: "checking", detail: `Repairing syntax error (${errSummary})` });
                    let repairedReply = "";
                    for await (const ev of traced("repair")(
                      {
                        model: body.model,
                        messages: [
                          ...workingMessages,
                          { role: "assistant", content },
                          {
                            role: "user",
                            content: `Deterministic parser check failed on your reply:\n${errSummary}\n\nReturn ONLY the corrected full reply with valid syntax.`,
                          },
                        ],
                        numCtx,
                        keepAlive: KEEP_ALIVE,
                        ...(caps.thinking ? { think: false } : {}),
                      },
                      signal,
                    )) {
                      if (ev.type === "text") repairedReply += ev.delta;
                      else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                    }
                    if (repairedReply.trim()) {
                      const secondCheck = await verifyFencedCodeBlocks(repairedReply, signal);
                      if (secondCheck.errors.length < initialCheck.errors.length) {
                        content = repairedReply.trim();
                        emit({ type: "verification", status: "repaired", detail: "Auto-repaired code block via deterministic parser feedback" });
                        codeVerification = {
                          checkedBlocks: secondCheck.checkedBlocks,
                          repaired: true,
                          notes: [...secondCheck.notes, "Repaired 1 syntax defect via extrinsic parser check"],
                        };
                      }
                    }
                  }
                  codeVerification ??= {
                    checkedBlocks: initialCheck.checkedBlocks,
                    repaired: false,
                    notes:
                      initialCheck.errors.length === 0
                        ? [...initialCheck.notes]
                        : initialCheck.errors.map((e) => `${e.lang} #${e.blockIndex}: ${e.message}`),
                  };
                }
              }

              // 6b. Academic mode: deterministic citation check against the numbered sources, and 1 repair pass.
              let citationCheck: IntelligenceReceipt["citationCheck"];
              if (academic) {
                let check = checkIeeeCitations(content, academic.sources);
                let repaired = false;
                const errors = citationErrors(check);
                if (errors.length > 0) {
                  emit({ type: "verification", status: "checking", detail: `Fixing ${errors.length} citation problem${errors.length === 1 ? "" : "s"} (sources or pages it wasn't given)` });
                  let fixed = "";
                  for await (const ev of traced("repair")(
                    {
                      model: body.model,
                      messages: [...workingMessages, { role: "assistant", content }, { role: "user", content: citationRepairPrompt(check, academic.sources) }],
                      numCtx,
                      keepAlive: KEEP_ALIVE,
                      ...(caps.thinking ? { think: false } : {}),
                    },
                    signal,
                  )) {
                    if (ev.type === "text") fixed += ev.delta;
                    else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                  }
                  const second = fixed.trim() ? checkIeeeCitations(fixed, academic.sources) : null;
                  if (second && citationErrors(second).length < errors.length) {
                    content = fixed.trim();
                    check = second;
                    repaired = true;
                    emit({ type: "verification", status: "repaired", detail: "Fixed citations that didn't match the sources" });
                  }
                } else if (check.citationCount > 0) {
                  emit({ type: "verification", status: "verified", detail: `${check.citationCount} citation${check.citationCount === 1 ? "" : "s"} match the sources` });
                }
                citationCheck = { sources: academic.sources.length, citations: check.citationCount, problems: check.problems.map((p) => p.detail), repaired };
              }

              // 6c. My voice: stock phrasing caught by code (phrases the user wrote themselves don't count), 1 rewrite.
              let styleCheck: IntelligenceReceipt["styleCheck"];
              if (body.writingMode === "my_voice") {
                const userText = `${body.content}\n${body.attachment?.content ?? ""}`;
                const stockIn = (text: string) => findStockPhrases(text).filter((p) => findStockPhrases(userText, [p]).length === 0);
                let found = stockIn(content);
                let repaired = false;
                if (found.length > 0) {
                  emit({ type: "verification", status: "checking", detail: `Rewriting ${found.length} stock phrase${found.length === 1 ? "" : "s"}` });
                  let rewritten = "";
                  for await (const ev of traced("repair")(
                    {
                      model: body.model,
                      messages: [
                        ...workingMessages,
                        { role: "assistant", content },
                        {
                          role: "user",
                          content: `Your reply uses stock phrasing: ${found.map((p) => `"${p}"`).join(", ")}. Rewrite it without these phrases, in the same voice and with the same content. Return ONLY the rewritten reply.`,
                        },
                      ],
                      numCtx,
                      keepAlive: KEEP_ALIVE,
                      ...(caps.thinking ? { think: false } : {}),
                    },
                    signal,
                  )) {
                    if (ev.type === "text") rewritten += ev.delta;
                    else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                  }
                  const after = rewritten.trim() ? stockIn(rewritten) : null;
                  if (after && after.length < found.length) {
                    content = rewritten.trim();
                    found = after;
                    repaired = true;
                    emit({ type: "verification", status: "repaired", detail: "Rewrote stock phrasing" });
                  }
                }
                styleCheck = { phrasesFound: found, repaired, voiceApplied: voiceProfile !== null };
              }

              // 7. Record Glass-Box Intelligence Receipt.
              receipt = {
                effortRequested: requestedEffort,
                effortResolved: effortDecision.resolved,
                effortReason: effortDecision.reason,
                thinkingBudgetTokens: effortDecision.thinkingBudgetTokens,
                ...(effortDecision.savedTokensEstimate > 0 ? { thinkingTokensSavedEstimate: effortDecision.savedTokensEstimate } : {}),
                ...(oscillationStopped ? { oscillationStopped: true, ...(oscillationReason ? { oscillationReason } : {}) } : {}),
                ...(budgetForcedCount > 0 ? { budgetForcedCount } : {}),
                ...(effortDecision.applyConciseCot ? { conciseCotApplied: true } : {}),
                ...(sanitized.sanitized ? { promptSanitizedForThinking: true } : {}),
                numCtx,
                rulerSafeCtx,
                activeHistoryTokens: windowHistory.activeTokens,
                // Receipt complications: where the turn's time went, summed over every inference call of the turn.
                timings: {
                  queueMs: Math.round(queueMs),
                  swapMs: Math.round(turnUsage.loadMs),
                  prefillMs: Math.round(turnUsage.prefillMs),
                  decodeMs: Math.round(turnUsage.decodeMs),
                  toolMs: Math.round(toolMs),
                  ...(turnUsage.inputTokens > 0 ? { promptTokens: turnUsage.inputTokens } : {}),
                  ...(turnUsage.sawCached ? { cachedPromptTokens: turnUsage.cachedInputTokens } : {}),
                },
                ...(deps.profiles
                  ? {
                      profile: deps.profiles.tag(
                        body.model,
                        effortDecision.thinkParam === false || !caps.thinking ? "instruct" : "thinking",
                        deps.engines.modelInfo(body.provider, body.model)?.family,
                      ),
                    }
                  : {}),
                ...(windowHistory.nextLedger?.compactedCount ? { compactedTurns: windowHistory.nextLedger.compactedCount } : {}),
                ...(dncChunkCount ? { divideAndConquerChunks: dncChunkCount } : {}),
                ...(palCalls.length > 0 ? { palCalls } : {}),
                ...(codeVerification ? { codeVerification } : {}),
                ...(citationCheck ? { citationCheck } : {}),
                ...(styleCheck ? { styleCheck } : {}),
                ...(ragResult
                  ? {
                      rag: {
                        mode: ragResult.mode,
                        retrieved: ragResult.citations.length,
                        cragStatus: ragResult.cragStatus,
                        citations: [...ragResult.citations],
                        ...(ragResult.rerankTopScore !== undefined ? { reranked: true, rerankTopScore: ragResult.rerankTopScore } : {}),
                      },
                    }
                  : {}),
              };
            } finally {
              deps.engines.setSwap(null);
            }
          },
          { signal, onPosition: (position) => emit({ type: "queued", position }) },
        );
        emit({ type: "done", message: finish("complete", null) });
      } catch (err) {
        if (clientSignal.aborted) {
          emit({ type: "done", message: finish("aborted", null) });
          return;
        }
        const appErr = signal.aborted
          ? new AppError("timeout", `The reply took longer than ${REPLY_TIMEOUT_MS / 60_000} minutes and was stopped.`, { cause: err })
          : err instanceof AppError && !isAbortError(err)
            ? err
            : new AppError("internal", "Something went wrong while generating the reply.", { cause: err });
        turnFailure = spanErrorFrom(appErr);
        log.warn("chat_reply_failed", { err });
        finish("error", appErr.message);
        emit({ type: "error", code: appErr.code, message: appErr.message });
      }
    },
  };
}
