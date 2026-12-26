import { randomUUID } from "node:crypto";
import {
  AppError,
  CONCISE_COT_DIRECTIVE,
  S1_WAIT_PROMPT,
  analyzeThinkingStream,
  classifyCognitiveEffort,
  isAbortError,
  isCloudModelName,
  remoteModelMessage,
  sanitizePromptForThinkingModel,
  shouldForceWaitBudget,
  type ChatMessage,
  type ChatRequest,
  type ChatStreamEvent,
  type CognitiveEffort,
  type ConversationId,
  type IntelligenceReceipt,
  dateContext,
  type MailLookup,
  type ProviderId,
  type PalCallSummary,
  type SendMessageBody,
  type StoredMessage,
  type ToolCall,
  type UsageStats,
} from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { LessonService } from "./lessons.ts";
import type { Logger } from "./log.ts";
import type { ProfileRegistry } from "./profiles.ts";
import { academicDirective, checkIeeeCitations, citationErrors, citationRepairPrompt, numberSources, withoutReferences } from "./academic.ts";
import { CHAT_ANSWER_DIRECTIVE, asksForStructure, tidyChatFormatting } from "./answer-layout.ts";
import { checkAgainstSource, checkConstraints, describeConstraints, detectWritingKind, hasConstraints, parseConstraints, writingDirective, writingRepairPrompt } from "./writing-checks.ts";
import { restsOnMemory } from "./memory-note.ts";
import { readYes } from "./answer-probability.ts";
import { checkClaims, claimRepairPrompt, openClaims, summarizeClaims, type CheckedClaim, type Evidence } from "./claim-check.ts";
import { readDocument, readsWhole, type ActiveDocument } from "./document-reading.ts";
import { splitPassages } from "./passages.ts";
import { relevancePrompt, rewriteFollowUp } from "./query-rewrite.ts";
import { readStandingRules } from "./standing-rules.ts";
import { PAL_TOOLS, executePalCall, verifyFencedCodeBlocks } from "./pal.ts";
import { isMailChatTool, mailAccess, mailChatToolSpecs, mailDirective, runMailLookup } from "./chat-mail.ts";
import type { GmailService } from "./gmail.ts";
import { skillPrompt, type SkillService } from "./skills.ts";
import {
  buildActiveWindowHistory,
  formatLedgerPromptBlock,
  neutralizeTags,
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
/** Searching mail, then reading a few emails, takes more rounds than a calculation. */
const MAX_MAIL_ROUNDS = 6;
/** A skill may take up to this share of the context; the conversation and the reply need the rest. */
const SKILL_CONTEXT_SHARE = 0.35;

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

/** Parts of the pipeline a bench can turn off, to measure what each one is worth. All on in the app. */
export interface ChatSwitches {
  /** The short guidance added for emails, summaries and prose. */
  readonly directives: boolean;
  /** Statements compared with their source passage, with one repair pass. */
  readonly claimCheck: boolean;
  /** Follow-ups rewritten as standalone questions before searching. */
  readonly queryRewrite: boolean;
  /** Documents that fit the context are sent whole instead of in parts. */
  readonly wholeDocument: boolean;
  /** Auto thinks before answering a question about a document or folder (ADR-0029). */
  readonly sourceThinking: boolean;
}
export const ALL_SWITCHES: ChatSwitches = { directives: true, claimCheck: true, queryRewrite: true, wholeDocument: true, sourceThinking: true };

export interface SendOptions {
  readonly switches?: Partial<ChatSwitches>;
  /** Fixed sampling seed for the reply, for benches. */
  readonly seed?: number;
  /** false: never offer the connected mailbox, for benches. */
  readonly mail?: boolean;
}

export interface ChatService {
  send(conversationId: ConversationId, body: SendMessageBody, emit: (event: ChatStreamEvent) => void, signal: AbortSignal, options?: SendOptions): Promise<void>;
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
  /** The connected mailbox: chat may search it and read emails (read-only). */
  gmail?: GmailService;
  /** The clock for the date line in prompts; tests fix it. */
  now?: () => Date;
  /** Earlier drafts the user rewrote, shown as examples when an email is asked for. */
  lessons?: LessonService;
  /** Skills the user can switch on for a message. */
  skills?: Pick<SkillService, "get">;
  /** Turns a model's raw P(supported) into a calibrated one (regulator.ts). */
  calibrateClaim?: (provider: ProviderId, model: string, probability: number) => number;
}): ChatService {
  const staleIndexNotified = new Set<string>();
  return {
    async send(conversationId, body, emit, clientSignal, options = {}) {
      const switches: ChatSwitches = { ...ALL_SWITCHES, ...options.switches };
      const correlationId = randomUUID();
      const log = deps.log.child({ correlationId, conversationId });
      const conversation = deps.store.getConversation(conversationId);
      if (!conversation) throw new AppError("not_found", "That conversation doesn't exist (it may have been deleted).");
      const provider = deps.engines.provider(body.provider);
      if (!provider) throw new AppError("validation_failed", `Unknown engine "${body.provider}".`);

      // A model on Ollama's servers gets plain conversation only: never files, folders or email, also not from earlier turns.
      const remote = deps.engines.modelInfo(body.provider, body.model)?.remote ?? (body.provider === "ollama" && isCloudModelName(body.model));
      if (remote) {
        const usedPrivateText = deps.store.listMessages(conversationId).some((m) => m.receipt?.document || m.receipt?.rag || m.receipt?.mailLookups?.length || m.receipt?.learnedFromEdits || m.receipt?.skill);
        if (body.skillId) throw new AppError("forbidden", `${remoteModelMessage(body.model)} Skills stay on this computer, so turn the skill off or choose a local model.`);
        if (body.attachment || body.workspaceId || usedPrivateText || deps.store.getDocument(conversationId)) {
          throw new AppError("forbidden", `${remoteModelMessage(body.model)} To use it anyway, start a new conversation without files or folders.`);
        }
      }

      const sensitive = body.workspaceId ? (deps.isSensitiveWorkspace?.(body.workspaceId) ?? true) : false;
      const chosenSkill = body.skillId ? (deps.skills?.get(body.skillId) ?? null) : null;
      if (body.skillId && !chosenSkill) throw new AppError("not_found", "That skill was removed. Choose another one under Options, or none.");
      if (chosenSkill?.source === "imported" && sensitive) {
        throw new AppError("forbidden", `“${chosenSkill.name}” was imported, and imported skills are off in sensitive folders. Turn off the skill or “Use my folder”.`);
      }

      const storedUserContent = body.attachment
        ? `${body.content}\n\n[Attached: ${body.attachment.name} (${body.attachment.content.length.toLocaleString("en-US")} chars)]`
        : body.content;

      // The document stays with the conversation until it is replaced or removed, so follow-ups can still ask about it.
      if (body.attachment) deps.store.setDocument(conversationId, body.attachment);
      const activeDoc: ActiveDocument | null = deps.store.getDocument(conversationId);

      const isFirstMessage = !deps.store.hasMessages(conversationId);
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
        traceInference(tracer, { provider: body.provider, parent: turnSpan, conversationId, purpose, totals: turnUsage }, request, provider.chat(remote ? { ...request, allowRemote: true } : request, callSignal));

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
              modelInfo?.architecture?.thinkingLevels ?? Boolean(caps.thinkLevels),
              switches.sourceThinking && (activeDoc !== null || Boolean(body.workspaceId && deps.rag)),
            );
            const thinkingActive = Boolean(effortDecision.thinkParam);
            const sanitized = sanitizePromptForThinkingModel(body.content, thinkingActive);

            const skill = chosenSkill && chosenSkill.tokens <= numCtx * SKILL_CONTEXT_SHARE ? chosenSkill : null;
            const skillTokens = skill?.tokens ?? 0;
            if (chosenSkill && !skill) {
              emit({ type: "notice", code: "skill_too_long", message: `“${chosenSkill.name}” is too long for this model's working memory, so this answer doesn't use it. Shorten the skill or choose a larger model.` });
            }

            const read = (doc: ActiveDocument, question: string, followUp: boolean) =>
              readDocument({
                doc,
                question,
                summary: writingKind === "summary",
                followUp,
                allowWhole: switches.wholeDocument,
                numCtx,
                rulerSafeCtx,
                extraTokens: skillTokens,
                chat: async function* (request, callSignal) {
                  for await (const ev of traced("extract")(request, callSignal)) {
                    if (swapMs > 0) deps.engines.setSwap(null);
                    if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                    yield ev;
                  }
                },
                model: body.model,
                keepAlive: KEEP_ALIVE,
                canThink: caps.thinking,
                onProgress: (part, total) => emit({ type: "verification", status: "checking", detail: `Reading ${doc.name}: part ${part} of ${total}` }),
                signal,
              });

            const today = (deps.now ?? (() => new Date()))();
            const mail = mailAccess(options.mail === false || remote ? undefined : deps.gmail, caps.tools, sensitive);
            const mailNote = mailDirective(mail, today);
            /** The system text every turn shares. With a document, anything that changes per turn goes after it. */
            const baseSystem = [SYSTEM_PROMPT, dateContext(today), ...(mailNote ? [mailNote] : [])];
            const priorStored = deps.store.listMessages(conversationId).filter((m) => m.id !== assistant.id);
            const earlier = priorStored.filter((m) => m.id !== userMessage.id && m.status !== "error" && m.content.trim());
            const writingKind = body.writingMode ? null : detectWritingKind(body.content, activeDoc !== null);

            // 2. The attached document (ADR-0021). One that fits is sent whole ahead of the conversation and stays cached.
            const sentWhole = activeDoc !== null && switches.wholeDocument && readsWhole(activeDoc.content, numCtx, rulerSafeCtx, skillTokens);
            const wholeReading = activeDoc && sentWhole ? await read(activeDoc, sanitized.text, false) : null;
            // Small side questions (rewriting, relevance, claims). They see only their own passage: with the whole document in
            // front, models doubted statements the passage plainly supports. The same context size keeps the model loaded.
            const helper = { model: body.model, numCtx, keepAlive: KEEP_ALIVE, canThink: caps.thinking };

            // 3. A follow-up is turned into a standalone question before anything is searched with it.
            let searchedAs: string | null = null;
            if (switches.queryRewrite && earlier.length > 0 && ((body.workspaceId && deps.rag) || (activeDoc && !wholeReading))) {
              searchedAs = await rewriteFollowUp(traced("rewrite"), { ...helper, history: earlier, message: sanitized.text }, signal);
            }
            const searchQuery = searchedAs ?? sanitized.text;

            // 4. Optional Workspace Hybrid RAG retrieval.
            let ragResult: RagQueryResult | null = null;
            if (body.workspaceId && deps.rag) {
              ragResult = await deps.rag
                .retrieve(body.workspaceId, searchQuery, signal, {
                  rawQuery: sanitized.text,
                  // A third of the context: the conversation, the instructions and the reply need the rest.
                  maxChars: Math.floor((numCtx * CHARS_PER_TOKEN) / 3),
                  relevance: (query, passage) =>
                    readYes(traced("relevance"), { ...helper, prompt: relevancePrompt(query, passage) }, signal).catch((err: unknown) => {
                      if (signal.aborted) throw err;
                      log.warn("relevance_check_failed", { err });
                      return null;
                    }),
                })
                .then((found) => {
                  // Null means the folder has no passages at all; without a word, "Use my folder" would look like it worked.
                  if (!found && !signal.aborted) {
                    emit({
                      type: "notice",
                      code: "folder_not_prepared",
                      message: sensitive
                        ? "This folder is marked sensitive, so chat can't search it. This answer doesn't use your files."
                        : "This folder isn't prepared for search, so this answer doesn't use your files. Open Folders and choose Prepare for search.",
                    });
                  }
                  return found;
                })
                .catch((err: unknown) => {
                  // Answer without grounding, but say so: a silent miss looks exactly like "no relevant files".
                  if (!signal.aborted) {
                    log.warn("rag_retrieve_failed", { err, workspaceId: body.workspaceId });
                    emit({ type: "notice", code: "rag_failed", message: "Couldn't search your folder, so this answer doesn't use your files. If it keeps happening, open Folders and choose Update search." });
                  }
                  return null;
                });
              if (ragResult) {
                emit({ type: "rag", mode: ragResult.mode, cragStatus: ragResult.cragStatus, citations: [...ragResult.citations] });
                if (ragResult.staleIndex && !staleIndexNotified.has(body.workspaceId)) {
                  staleIndexNotified.add(body.workspaceId);
                  emit({ type: "notice", code: "index_outdated", message: "This folder was prepared before your search model was installed, so only exact words were searched. Choose Update search under Folders to search by meaning too." });
                }
              }
            }

            const reading = wholeReading ?? (activeDoc ? await read(activeDoc, searchQuery, !body.attachment) : null);

            // Academic mode: number the sources the model is shown, so its citations can be checked afterwards.
            const academic =
              body.writingMode === "academic_ieee"
                ? numberSources(
                    ragResult?.passages ?? [],
                    activeDoc && reading && reading.parts?.read !== 0 ? { name: activeDoc.name, pages: reading.shownPages } : undefined,
                  )
                : null;

            // 4. Build active RULER window history & update episodic Conversation Ledger if turns rolled off.
            const palActive = caps.tools && (body.enablePal === true || (body.enablePal !== false && effortDecision.suggestPal));
            const mailActive = mail.kind === "tools";
            const chatTools = [...(palActive ? PAL_TOOLS : []), ...(mailActive ? mailChatToolSpecs() : [])];
            const toolsActive = chatTools.length > 0;
            const maxToolRounds = mailActive ? MAX_MAIL_ROUNDS : MAX_PAL_ROUNDS;
            const turnParts: string[] = [];
            if (skill) turnParts.push(skillPrompt(skill, { calculate: palActive, mail: mailActive }));
            if (academic) turnParts.push(academicDirective(academic.sources));
            // A writing request without a chosen style gets guidance for its kind (ADR-0020); a style brings its own.
            if (writingKind && switches.directives) turnParts.push(writingDirective(writingKind));
            // Not in benches (their result would depend on what was stored) and not in sensitive folders.
            const lessons = writingKind === "email" && !sensitive && !remote && options.mail !== false ? (deps.lessons?.examplesFor("email", body.content) ?? "") : "";
            if (lessons) turnParts.push(lessons);
            // Writing requests, styles, skills and requests for a list decide their own format.
            const plainAnswer = writingKind === null && body.writingMode === undefined && !skill && !asksForStructure(body.content);
            if (plainAnswer) turnParts.push(CHAT_ANSWER_DIRECTIVE);
            if (effortDecision.applyConciseCot) turnParts.push(CONCISE_COT_DIRECTIVE);
            if (palActive) {
              turnParts.push(
                "You have deterministic local compute tools (`compute_js`, `compute_sql`). Use them for calculations, date math, aggregations, or data queries rather than guessing in your head.",
              );
            }
            // In academic mode the passages carry their exact citation labels instead of [file:L] spans.
            const contextBlock = academic ? academic.passagesBlock : (ragResult?.contextBlock ?? "");
            const wholePrefix = reading?.prefix ?? [];
            // After a whole document the skill goes with the question instead of the system text, which counts it already.
            const reserved = (reading?.tokens ?? 0) + estimateTokens(contextBlock) + (wholePrefix.length ? skillTokens : 0);
            const windowWith = (ledger: typeof conversation.ledger) =>
              buildActiveWindowHistory(
                priorStored,
                (wholePrefix.length ? baseSystem : [...baseSystem, ...turnParts]).join(" "),
                numCtx,
                rulerSafeCtx,
                ledger,
                reserved,
                wholePrefix.length ? 0 : skillTokens,
              );
            let windowHistory = windowWith(conversation.ledger);
            // Messages that just left the window are read for standing rules, which then stay in the summary (ADR-0035).
            const withRules = windowHistory.nextLedger ? await readStandingRules(traced("rules"), helper, windowHistory.nextLedger, windowHistory.evicted, signal) : null;
            if (withRules) windowHistory = windowWith(withRules);
            if (windowHistory.evicted.length > 0 && windowHistory.nextLedger) {
              deps.store.updateConversationLedger(conversationId, windowHistory.nextLedger);
            }

            const [systemMessage, ...recent] = windowHistory.messages;
            // The document follows the system text, which then must not change between turns: what does change (this
            // turn's instructions, the summary of older messages) goes with the question instead.
            const workingMessages: ChatMessage[] = wholePrefix.length
              ? [{ role: "system", content: baseSystem.join(" ") }, ...(recent[0]?.role === "assistant" ? wholePrefix.slice(0, 1) : wholePrefix), ...recent]
              : [...windowHistory.messages];
            const turnNote = wholePrefix.length ? [...turnParts, formatLedgerPromptBlock(windowHistory.nextLedger).trim()].filter(Boolean).join("\n\n") : "";
            const lastIdx = workingMessages.length - 1;
            if (lastIdx >= 1 && workingMessages[lastIdx]?.role === "user") {
              const ragPrefix = contextBlock ? `${contextBlock}\n\n` : "";
              workingMessages[lastIdx] = {
                role: "user",
                content: `${turnNote ? `${turnNote}\n\n` : ""}${ragPrefix}${sanitized.text}${reading?.questionContext ?? ""}`,
              };
            }

            const palCalls: PalCallSummary[] = [];
            const mailLookups: MailLookup[] = [];
            let oscillationStopped = false;
            let oscillationReason: string | undefined;
            let budgetForcedCount = 0;

            log.info("chat_request_started", {
              provider: body.provider,
              model: body.model,
              numCtx,
              effort: effortDecision.resolved,
              palActive,
              mailActive,
              messages: workingMessages.length,
              swapMs,
            });

            try {
              // 5. Main generation loop (supports PAL tool rounds, live oscillation early-exit, and s1 budget forcing).
              for (let round = 0; round <= (toolsActive ? maxToolRounds : 0); round++) {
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
                      ...(toolsActive && round < maxToolRounds ? { tools: chatTools } : {}),
                      ...(effectiveThink !== undefined ? { think: effectiveThink } : {}),
                      ...(options.seed !== undefined ? { seed: options.seed } : {}),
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

                // Execute the tool calls the model asked for: PAL compute, or a read-only look into the mailbox.
                if (toolsActive && roundToolCalls.length > 0) {
                  workingMessages.push({ role: "assistant", content: roundText, toolCalls: roundToolCalls });
                  for (const tc of roundToolCalls) {
                    const toolSpan = startToolSpan(tracer, { name: tc.name, callId: tc.id, parent: turnSpan, conversationId });
                    toolSpan.setContent({ "gen_ai.tool.call.arguments": JSON.stringify(tc.arguments) });
                    const toolStarted = performance.now();
                    if (mailActive && deps.gmail && isMailChatTool(tc.name)) {
                      const res = await runMailLookup(tc.name, tc.arguments, deps.gmail, signal)
                        .catch((err: unknown) => {
                          toolSpan.end(spanErrorFrom(err));
                          throw err;
                        })
                        .finally(() => {
                          toolMs += performance.now() - toolStarted;
                        });
                      toolSpan.setContent({ "gen_ai.tool.call.result": res.text });
                      toolSpan.end(res.lookup.ok ? undefined : { type: "tool_error" });
                      mailLookups.push(res.lookup);
                      emit({ type: "mail", lookup: res.lookup });
                      workingMessages.push({
                        role: "tool",
                        content: `<tool_output name="${tc.name}">\n${neutralizeTags(res.text)}\n</tool_output>`,
                        toolCallId: tc.id,
                        toolName: tc.name,
                      });
                      continue;
                    }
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

              if (plainAnswer) content = tidyChatFormatting(content, body.content);

              // 6a. Writing checks (ADR-0020): the limits the user stated, and a summary's figures and pages against the
              // attached document. One repair pass, kept only when it leaves fewer problems.
              let writingCheck: IntelligenceReceipt["writingCheck"];
              const constraints = writingKind || body.writingMode ? parseConstraints(body.content) : {};
              const sourceText = writingKind === "summary" && activeDoc ? activeDoc.content : null;
              // What the user wrote in this conversation, so far: their own figures and names aren't the model's claims.
              const userFigures = [body.content, ...earlier.filter((m) => m.role === "user").map((m) => m.content)].join("\n");
              if (content.trim() && (hasConstraints(constraints) || sourceText)) {
                const problemsIn = (text: string) => [
                  ...checkConstraints(academic ? withoutReferences(text) : text, constraints),
                  ...(sourceText ? checkAgainstSource(text, sourceText, userFigures) : []),
                ];
                let problems = problemsIn(content);
                let repaired = false;
                if (problems.length > 0) {
                  emit({ type: "verification", status: "checking", detail: `Fixing ${problems.length} writing problem${problems.length === 1 ? "" : "s"} (${problems.map((p) => p.kind.replace(/_/g, " ")).join(", ")})` });
                  let fixed = "";
                  for await (const ev of traced("repair")(
                    {
                      model: body.model,
                      messages: [...workingMessages, { role: "assistant", content }, { role: "user", content: writingRepairPrompt(problems) }],
                      numCtx,
                      keepAlive: KEEP_ALIVE,
                      ...(caps.thinking ? { think: false } : {}),
                    },
                    signal,
                  )) {
                    if (ev.type === "text") fixed += ev.delta;
                    else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                  }
                  const after = fixed.trim() ? problemsIn(fixed.trim()) : null;
                  if (after && after.length < problems.length) {
                    content = fixed.trim();
                    problems = after;
                    repaired = true;
                    emit({ type: "verification", status: "repaired", detail: "Fixed the reply to match the request" });
                  }
                } else {
                  emit({ type: "verification", status: "verified", detail: sourceText ? "Figures and pages match the document" : "Matches the length and format asked for" });
                }
                writingCheck = { kind: writingKind, constraints: describeConstraints(constraints), sourceChecked: sourceText !== null, problems: problems.map((p) => p.detail), repaired };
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

              // 6c. Claim check (ADR-0022): each statement against the passage it rests on, and one repair pass.
              let claimCheck: IntelligenceReceipt["claimCheck"];
              const corpus: readonly Evidence[] = academic
                ? [
                    ...academic.corpus,
                    ...(activeDoc ? splitPassages(activeDoc.content).map((p) => ({ source: academic.sources.find((x) => x.kind === "attachment")?.n ?? null, page: p.page, text: p.text })) : []),
                  ]
                : sourceText
                  ? splitPassages(sourceText).map((p) => ({ source: null, page: p.page, text: p.text }))
                  : [];
              if (switches.claimCheck && content.trim() && corpus.length > 0) {
                const inspect = (reply: string, known?: ReadonlyMap<string, CheckedClaim>) =>
                  checkClaims({
                    reply,
                    corpus,
                    chat: traced("claim_check"),
                    request: helper,
                    citedOnly: academic !== null,
                    ...(deps.calibrateClaim ? { calibrate: (p: number) => deps.calibrateClaim!(body.provider, body.model, p) } : {}),
                    ...(known ? { known } : {}),
                    onProgress: (done, total) => emit({ type: "verification", status: "checking", detail: `Checking statement ${done} of ${total} against the source` }),
                    signal,
                  });
                try {
                  let check = await inspect(content);
                  let repaired = false;
                  const open = openClaims(check);
                  if (open.length > 0) {
                    emit({ type: "verification", status: "checking", detail: `Rewriting ${open.length} statement${open.length === 1 ? "" : "s"} the source doesn't seem to support` });
                    let fixed = "";
                    for await (const ev of traced("repair")(
                      {
                        model: body.model,
                        messages: [...workingMessages, { role: "assistant", content }, { role: "user", content: claimRepairPrompt(open) }],
                        numCtx,
                        keepAlive: KEEP_ALIVE,
                        ...(caps.thinking ? { think: false } : {}),
                      },
                      signal,
                    )) {
                      if (ev.type === "text") fixed += ev.delta;
                      else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
                    }
                    fixed = fixed.trim();
                    // Kept only when fewer statements fail and no check that already passed is broken by it.
                    const limits = (text: string) =>
                      checkConstraints(academic ? withoutReferences(text) : text, constraints).length +
                      (sourceText ? checkAgainstSource(text, sourceText, userFigures).length : 0) +
                      (academic ? citationErrors(checkIeeeCitations(text, academic.sources)).length : 0);
                    if (fixed && limits(fixed) <= limits(content)) {
                      const second = await inspect(fixed, new Map(check.checked.map((c) => [c.claim, c])));
                      if (second.checked.length > 0 && openClaims(second).length < open.length) {
                        content = fixed;
                        check = second;
                        repaired = true;
                        emit({ type: "verification", status: "repaired", detail: "Rewrote statements the source didn't support" });
                      }
                    }
                  }
                  claimCheck = summarizeClaims(check, repaired) ?? undefined;
                  if (claimCheck && !repaired && claimCheck.supported === claimCheck.checked) {
                    emit({ type: "verification", status: "verified", detail: `${claimCheck.supported} of ${claimCheck.checked} statements supported by the source` });
                  }
                } catch (err) {
                  // The reply is already written: a failed check must not turn it into an error.
                  if (signal.aborted) throw err;
                  log.warn("claim_check_failed", { err });
                }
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
                ...(reading?.parts?.read ? { divideAndConquerChunks: reading.parts.read } : {}),
                ...(activeDoc && reading
                  ? {
                      document: {
                        name: activeDoc.name,
                        mode: reading.mode,
                        ...(reading.parts ? { partsRead: reading.parts.read, partsTotal: reading.parts.total, ...(reading.parts.cut ? { partsCut: reading.parts.cut } : {}) } : {}),
                      },
                    }
                  : {}),
                ...(!reading && !ragResult?.citations.length && !mailLookups.length && !palCalls.length && restsOnMemory(content, body.content, userFigures) ? { fromMemory: true } : {}),
                ...(searchedAs ? { searchedAs } : {}),
                ...(palCalls.length > 0 ? { palCalls } : {}),
                ...(mailLookups.length > 0 ? { mailLookups } : {}),
                ...(codeVerification ? { codeVerification } : {}),
                ...(citationCheck ? { citationCheck } : {}),
                ...(lessons ? { learnedFromEdits: true } : {}),
                ...(skill ? { skill: { id: skill.id, name: skill.name, version: skill.version } } : {}),
                ...(writingCheck ? { writingCheck } : {}),
                ...(claimCheck ? { claimCheck } : {}),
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
