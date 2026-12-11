import { randomBytes } from "node:crypto";
import type { ChatEvent, ChatRequest, DoneReason, ProviderId, UsageStats } from "@co/core";
import type { Logger } from "./log.ts";

/**
 * Optional OpenTelemetry traces, exported as OTLP/HTTP JSON with plain fetch (no OTel SDK: dependency minimalism).
 * Off unless CO_OTLP_ENDPOINT is set. Names follow the standalone GenAI semantic conventions, pinned here because
 * every GenAI convention is still "Development" status and names keep moving:
 * https://github.com/open-telemetry/semantic-conventions-genai (docs/gen-ai/client-inference.md, gen-ai-agent-spans.md,
 * execute-tool.md). App-specific extras live under `co.*`.
 *
 * Contract: nothing here throws into, or waits on, the request path. Spans are queued in memory, flushed in batches on
 * a timer, and dropped (with one warn line per outage) if the collector is down.
 */
export const GENAI_SEMCONV = "0.1.0";

export type ContentCapture = "NO_CONTENT" | "SPAN_ONLY" | "EVENT_ONLY" | "SPAN_AND_EVENT";

export interface TelemetryConfig {
  /** Full OTLP/HTTP traces URL (…/v1/traces). */
  readonly tracesUrl: string;
  readonly contentCapture: ContentCapture;
}

const LOOPBACK_HOSTS = new Set(["localhost", "[::1]", "::1"]);

function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase()) || /^127(\.\d{1,3}){3}$/.test(hostname);
}

/** Parses the OTel content-capture switch: case-insensitive, and anything unknown means NO_CONTENT (spec default). */
export function parseContentCapture(value: string | undefined): ContentCapture {
  const v = (value ?? "").trim().toUpperCase();
  return v === "SPAN_ONLY" || v === "EVENT_ONLY" || v === "SPAN_AND_EVENT" ? v : "NO_CONTENT";
}

/**
 * Reads CO_OTLP_ENDPOINT / CO_OTLP_ALLOW_REMOTE / OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT.
 * The endpoint is a base URL like OTEL_EXPORTER_OTLP_ENDPOINT (`/v1/traces` is appended unless already there).
 * A non-loopback collector would ship prompts' metadata off the machine, so it needs CO_OTLP_ALLOW_REMOTE=1.
 */
export function parseTelemetryEnv(
  env: Readonly<Record<string, string | undefined>>,
): { readonly ok: true; readonly config: TelemetryConfig | null } | { readonly ok: false; readonly message: string } {
  const raw = env["CO_OTLP_ENDPOINT"]?.trim();
  if (!raw) return { ok: true, config: null };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, message: `CO_OTLP_ENDPOINT is not a valid URL: ${raw}` };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, message: "CO_OTLP_ENDPOINT must be an http:// or https:// URL." };
  if (url.username || url.password) return { ok: false, message: "CO_OTLP_ENDPOINT must not contain credentials." };
  if (!isLoopbackHost(url.hostname) && env["CO_OTLP_ALLOW_REMOTE"] !== "1") {
    return {
      ok: false,
      message: `CO_OTLP_ENDPOINT=${url.origin} is not on this machine. Traces stay local by default; set CO_OTLP_ALLOW_REMOTE=1 to send them to a remote collector.`,
    };
  }
  const base = url.pathname.replace(/\/+$/, "");
  url.pathname = base.endsWith("/v1/traces") ? base : `${base}/v1/traces`;
  return { ok: true, config: { tracesUrl: url.toString(), contentCapture: parseContentCapture(env["OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT"]) } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Spans

export type AttributeValue = string | number | boolean | readonly string[];
export type Attributes = Readonly<Record<string, AttributeValue | undefined>>;

export interface SpanContext {
  readonly traceId: string;
  readonly spanId: string;
}

/** OTLP SpanKind numbers. */
export const SpanKind = { INTERNAL: 1, CLIENT: 3 } as const;
export type SpanKind = (typeof SpanKind)[keyof typeof SpanKind];

export interface SpanError {
  /** Low-cardinality `error.type` (an AppError code, an exception name, or `_OTHER`). */
  readonly type: string;
  readonly message?: string;
}

export interface Span {
  readonly context: SpanContext;
  /** Whether content attributes (messages, tool arguments/results) may be recorded on this span. */
  readonly captureContent: boolean;
  setAttributes(attrs: Attributes): void;
  /** Records content attributes only when capture is on and the span is not in a sensitive tree; otherwise a no-op. */
  setContent(attrs: Attributes): void;
  /** Ends the span once (later calls are ignored). With an error, sets `error.type` and status ERROR. */
  end(error?: SpanError): void;
}

export interface StartSpanOptions {
  readonly parent?: Span | SpanContext;
  readonly kind?: SpanKind;
  /** A sensitive workspace: this span and every descendant never carry content, whatever the capture setting. */
  readonly sensitive?: boolean;
}

export interface Tracer {
  readonly enabled: boolean;
  startSpan(name: string, attrs: Attributes, options?: StartSpanOptions): Span;
  /** Sends whatever is queued now. Resolves even when the collector is down. */
  flush(): Promise<void>;
  /** Flushes and stops the timer. */
  shutdown(): Promise<void>;
}

/**
 * Attributes that carry user or model content. They are stripped at export from any span that may not capture
 * content, so a caller using setAttributes by mistake still cannot leak them.
 */
const CONTENT_KEYS = new Set([
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.system_instructions",
  "gen_ai.tool.definitions",
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "gen_ai.retrieval.query.text",
  "gen_ai.prompt.variables",
  "gen_ai.memory.query.text",
  "gen_ai.memory.records",
]);

/** Attributes the conventions type as double: a whole-number JS value must still be sent as doubleValue. */
const DOUBLE_KEYS = new Set([
  "gen_ai.request.temperature",
  "gen_ai.request.top_p",
  "gen_ai.request.presence_penalty",
  "gen_ai.request.frequency_penalty",
  "gen_ai.response.time_to_first_chunk",
]);

const MAX_STRING = 16_384;

// Wall-clock anchor + monotonic offset: start/end never go backwards if the system clock is adjusted mid-span.
const EPOCH_NS = BigInt(Date.now()) * 1_000_000n - process.hrtime.bigint();
const nowNs = (): bigint => EPOCH_NS + process.hrtime.bigint();

const hex = (bytes: number): string => randomBytes(bytes).toString("hex");

interface FinishedSpan {
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | undefined;
  readonly name: string;
  readonly kind: SpanKind;
  readonly start: bigint;
  readonly end: bigint;
  readonly attributes: Map<string, AttributeValue>;
  readonly error: SpanError | undefined;
}

type OtlpAnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: OtlpAnyValue[] } };

function encodeValue(key: string, v: AttributeValue): OtlpAnyValue {
  if (typeof v === "string") return { stringValue: v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…` : v };
  if (typeof v === "boolean") return { boolValue: v };
  if (typeof v === "number") return Number.isInteger(v) && !DOUBLE_KEYS.has(key) ? { intValue: String(v) } : { doubleValue: v };
  return { arrayValue: { values: v.map((s) => ({ stringValue: s })) } };
}

function isSpan(p: Span | SpanContext): p is Span {
  return "context" in p;
}

/** Builds the OTLP/HTTP JSON body (ids are hex, 64-bit integers are strings, per the OTLP JSON mapping). */
function encodeOtlp(spans: readonly FinishedSpan[], serviceVersion: string): unknown {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.name", value: { stringValue: "clockwork-orchestrator" } },
            { key: "service.version", value: { stringValue: serviceVersion } },
          ],
        },
        scopeSpans: [
          {
            scope: { name: "clockwork-orchestrator", version: serviceVersion, attributes: [{ key: "co.genai_semconv", value: { stringValue: GENAI_SEMCONV } }] },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
              name: s.name,
              kind: s.kind,
              startTimeUnixNano: s.start.toString(),
              endTimeUnixNano: s.end.toString(),
              attributes: [...s.attributes].map(([key, v]) => ({ key, value: encodeValue(key, v) })),
              status: s.error ? { code: 2, message: s.error.message ?? s.error.type } : { code: 0 },
            })),
          },
        ],
      },
    ],
  };
}

export interface TracerOptions {
  readonly config: TelemetryConfig | null;
  readonly log: Logger;
  readonly serviceVersion: string;
  readonly fetch?: typeof fetch;
  readonly flushIntervalMs?: number;
  readonly maxBatch?: number;
  /** Spans held while the collector is slow; beyond this, new spans are dropped. */
  readonly maxQueue?: number;
  readonly exportTimeoutMs?: number;
}

const NOOP_SPAN: Span = {
  context: { traceId: "0".repeat(32), spanId: "0".repeat(16) },
  captureContent: false,
  setAttributes: () => undefined,
  setContent: () => undefined,
  end: () => undefined,
};

export const noopTracer: Tracer = {
  enabled: false,
  startSpan: () => NOOP_SPAN,
  flush: async () => undefined,
  shutdown: async () => undefined,
};

export function createTracer(options: TracerOptions): Tracer {
  const config = options.config;
  if (!config) return noopTracer;
  const doFetch = options.fetch ?? fetch;
  const flushIntervalMs = options.flushIntervalMs ?? 2_000;
  const maxBatch = options.maxBatch ?? 256;
  const maxQueue = options.maxQueue ?? 4_096;
  const exportTimeoutMs = options.exportTimeoutMs ?? 5_000;
  const contentOn = config.contentCapture === "SPAN_ONLY" || config.contentCapture === "SPAN_AND_EVENT";
  const log = options.log;

  const queue: FinishedSpan[] = [];
  let timer: NodeJS.Timeout | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  let failing = false;
  let dropped = 0;

  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush();
    }, flushIntervalMs);
    timer.unref();
  };

  const sendBatch = async (batch: FinishedSpan[]): Promise<void> => {
    try {
      const res = await doFetch(config.tracesUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(encodeOtlp(batch, options.serviceVersion)),
        signal: AbortSignal.timeout(exportTimeoutMs),
      });
      await res.body?.cancel().catch(() => undefined);
      if (!res.ok) throw new Error(`collector answered HTTP ${res.status}`);
      if (failing) log.info("otlp_export_recovered", { droppedSpans: dropped });
      failing = false;
      dropped = 0;
    } catch (err) {
      dropped += batch.length;
      // One warn per outage, not per batch: a missing collector must not flood the log.
      if (!failing) log.warn("otlp_export_failed", { err, droppedSpans: batch.length, endpoint: new URL(config.tracesUrl).origin });
      failing = true;
    }
  };

  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    // Exports are serialized so batches reach the collector in order and never pile up concurrently.
    inFlight = inFlight.then(async () => {
      while (queue.length > 0) await sendBatch(queue.splice(0, maxBatch));
    });
    return inFlight;
  };

  const enqueue = (span: FinishedSpan) => {
    if (queue.length >= maxQueue) {
      dropped++;
      return;
    }
    queue.push(span);
    if (queue.length >= maxBatch) void flush();
    else schedule();
  };

  return {
    enabled: true,
    startSpan(name, attrs, opts = {}) {
      const parent = opts.parent;
      const parentCtx = parent ? (isSpan(parent) ? parent.context : parent) : undefined;
      const parentCapture = parent && isSpan(parent) ? parent.captureContent : true;
      const captureContent = contentOn && !opts.sensitive && parentCapture;
      const context: SpanContext = { traceId: parentCtx?.traceId ?? hex(16), spanId: hex(8) };
      const attributes = new Map<string, AttributeValue>();
      const put = (a: Attributes) => {
        for (const [k, v] of Object.entries(a)) if (v !== undefined && !(typeof v === "number" && !Number.isFinite(v))) attributes.set(k, v);
      };
      put(attrs);
      const start = nowNs();
      let ended = false;
      return {
        context,
        captureContent,
        setAttributes: (a) => {
          if (!ended) put(a);
        },
        setContent: (a) => {
          if (!ended && captureContent) put(a);
        },
        end: (error) => {
          if (ended) return;
          ended = true;
          if (error) attributes.set("error.type", error.type);
          if (!captureContent) for (const k of CONTENT_KEYS) attributes.delete(k);
          enqueue({
            traceId: context.traceId,
            spanId: context.spanId,
            parentSpanId: parentCtx?.spanId,
            name,
            kind: opts.kind ?? SpanKind.INTERNAL,
            start,
            end: nowNs(),
            attributes,
            error,
          });
        },
      };
    },
    flush,
    async shutdown() {
      await flush();
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// W3C Trace Context (for MCP `_meta.traceparent` propagation)

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/** `00-{traceId}-{spanId}-01`, or undefined for a disabled tracer's no-op span (nothing to correlate with). */
export function formatTraceparent(span: Span | SpanContext): string | undefined {
  const ctx = isSpan(span) ? span.context : span;
  if (/^0+$/.test(ctx.traceId)) return undefined;
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

export function parseTraceparent(value: string | undefined): SpanContext | null {
  const m = TRACEPARENT.exec((value ?? "").trim());
  if (!m?.[1] || !m[2] || /^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1], spanId: m[2] };
}

// ---------------------------------------------------------------------------------------------------------------------
// GenAI span helpers

/** `gen_ai.provider.name`: `ollama` is a well-known value; the others are not listed, so they get custom names. */
export function genAiProviderName(provider: ProviderId): string {
  switch (provider) {
    case "ollama":
      return "ollama";
    case "llamacpp":
      return "llama_cpp";
    case "lmstudio":
      return "lm_studio";
    case "openaiCompat":
      return "openai_compatible";
  }
}

/** Tokens and engine timings summed over every inference call in one scope (a chat turn, a task step). */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  sawCached: boolean;
  loadMs: number;
  prefillMs: number;
  decodeMs: number;
  calls: number;
}

export function emptyUsageTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, sawCached: false, loadMs: 0, prefillMs: 0, decodeMs: 0, calls: 0 };
}

export function addUsage(totals: UsageTotals, u: UsageStats): void {
  totals.inputTokens += u.promptTokens ?? 0;
  totals.outputTokens += u.completionTokens ?? 0;
  if (u.cachedPromptTokens !== undefined) {
    totals.cachedInputTokens += u.cachedPromptTokens;
    totals.sawCached = true;
  }
  totals.loadMs += u.loadDurationMs ?? 0;
  totals.prefillMs += u.promptEvalMs ?? 0;
  totals.decodeMs += u.evalMs ?? 0;
}

/** Standard usage attributes (+ `co.*` engine timings) for a span covering `totals`. */
export function usageAttributes(totals: UsageTotals): Attributes {
  return {
    "gen_ai.usage.input_tokens": totals.inputTokens,
    "gen_ai.usage.output_tokens": totals.outputTokens,
    ...(totals.cachedInputTokens > 0 ? { "gen_ai.usage.cache_read.input_tokens": totals.cachedInputTokens } : {}),
    "co.model_load_ms": Math.round(totals.loadMs),
    "co.prefill_ms": Math.round(totals.prefillMs),
    "co.decode_ms": Math.round(totals.decodeMs),
  };
}

function errorOf(err: unknown): SpanError {
  if (err && typeof err === "object") {
    const code = "code" in err && typeof err.code === "string" ? err.code : undefined;
    const name = err instanceof Error ? err.name : undefined;
    return { type: code ?? name ?? "_OTHER", ...(err instanceof Error ? { message: err.message } : {}) };
  }
  return { type: "_OTHER" };
}

/** OpenTelemetry-shaped message content: `[{ role, parts: [{ type: "text", content }] }]`, as a JSON string. */
export function messagesContent(messages: readonly { role: string; content: string }[]): string {
  return JSON.stringify(messages.map((m) => ({ role: m.role, parts: [{ type: "text", content: m.content }] })));
}

export interface InferenceScope {
  readonly provider: ProviderId;
  readonly parent?: Span;
  readonly conversationId?: string;
  /** Why the call was made (`main`, `extract`, `finalize`, `repair`, a step id): recorded as `co.purpose`. */
  readonly purpose?: string;
  /** Every usage event is also added here, so the caller gets turn totals without a second pass. */
  readonly totals?: UsageTotals;
}

/**
 * Wraps one streaming inference call in a `chat {model}` CLIENT span: request parameters, time to first chunk,
 * usage, finish reason, error.type. Events pass through unchanged; breaking out of the loop ends the span with
 * finish reason `interrupted`.
 */
export async function* traceInference(
  tracer: Tracer,
  scope: InferenceScope,
  request: ChatRequest,
  stream: AsyncIterable<ChatEvent>,
): AsyncGenerator<ChatEvent> {
  const startedAt = performance.now();
  const span = tracer.startSpan(
    `chat ${request.model}`,
    {
      "gen_ai.operation.name": "chat",
      "gen_ai.provider.name": genAiProviderName(scope.provider),
      "gen_ai.request.model": request.model,
      "gen_ai.request.stream": true,
      "gen_ai.request.max_tokens": request.maxTokens,
      "gen_ai.request.temperature": request.temperature,
      "gen_ai.request.top_p": request.topP,
      "gen_ai.request.top_k": request.topK,
      "gen_ai.request.presence_penalty": request.presencePenalty,
      "gen_ai.conversation.id": scope.conversationId,
      "co.purpose": scope.purpose,
      "co.num_ctx": request.numCtx,
      ...(request.think !== undefined ? { "co.think": String(request.think) } : {}),
    },
    { kind: SpanKind.CLIENT, ...(scope.parent ? { parent: scope.parent } : {}) },
  );
  span.setContent({ "gen_ai.input.messages": messagesContent(request.messages) });
  const local = emptyUsageTotals();
  let firstChunk = false;
  let finish: DoneReason | "interrupted" = "interrupted";
  let output = "";
  let failure: SpanError | undefined;
  if (scope.totals) scope.totals.calls++;
  try {
    for await (const ev of stream) {
      if (!firstChunk && (ev.type === "text" || ev.type === "thinking" || ev.type === "toolCall")) {
        firstChunk = true;
        span.setAttributes({ "gen_ai.response.time_to_first_chunk": (performance.now() - startedAt) / 1000 });
      }
      if (ev.type === "text" && span.captureContent) output += ev.delta;
      else if (ev.type === "usage") {
        addUsage(local, ev.usage);
        if (scope.totals) addUsage(scope.totals, ev.usage);
      } else if (ev.type === "done") finish = ev.reason;
      yield ev;
    }
  } catch (err) {
    failure = errorOf(err);
    finish = "error";
    throw err;
  } finally {
    span.setAttributes({ "gen_ai.response.model": request.model, "gen_ai.response.finish_reasons": [finish], ...usageAttributes(local) });
    if (output) span.setContent({ "gen_ai.output.messages": messagesContent([{ role: "assistant", content: output }]) });
    span.end(failure);
  }
}

/** `execute_tool {name}` (INTERNAL). Put arguments/results through `span.setContent` so the capture rules apply. */
export function startToolSpan(
  tracer: Tracer,
  tool: { readonly name: string; readonly callId?: string; readonly type?: "function" | "extension" | "datastore"; readonly parent?: Span; readonly conversationId?: string },
  attrs: Attributes = {},
): Span {
  return tracer.startSpan(
    `execute_tool ${tool.name}`,
    {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": tool.name,
      "gen_ai.tool.call.id": tool.callId,
      "gen_ai.tool.type": tool.type ?? "function",
      "gen_ai.conversation.id": tool.conversationId,
      ...attrs,
    },
    { kind: SpanKind.INTERNAL, ...(tool.parent ? { parent: tool.parent } : {}) },
  );
}

/**
 * `invoke_workflow {name}`: app-defined control flow (a chat turn, a delegated task). Start the root of a tree with
 * `sensitive` for sensitive workspaces: no descendant can then carry content.
 */
export function startWorkflowSpan(
  tracer: Tracer,
  workflow: { readonly name: string; readonly parent?: Span; readonly sensitive?: boolean; readonly conversationId?: string; readonly model?: string },
  attrs: Attributes = {},
): Span {
  return tracer.startSpan(
    `invoke_workflow ${workflow.name}`,
    {
      "gen_ai.operation.name": "invoke_workflow",
      "gen_ai.agent.name": workflow.name,
      "gen_ai.conversation.id": workflow.conversationId,
      "gen_ai.request.model": workflow.model,
      ...(workflow.parent ? {} : { "gen_ai.agent.invocation.root": true }),
      ...attrs,
    },
    { kind: SpanKind.INTERNAL, ...(workflow.parent ? { parent: workflow.parent } : {}), ...(workflow.sensitive ? { sensitive: true } : {}) },
  );
}

/** `invoke_agent {name}`: a step where the model drives control flow through tool calls. */
export function startAgentSpan(
  tracer: Tracer,
  agent: { readonly name: string; readonly parent?: Span; readonly sensitive?: boolean; readonly model?: string; readonly conversationId?: string },
  attrs: Attributes = {},
): Span {
  return tracer.startSpan(
    `invoke_agent ${agent.name}`,
    {
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.name": agent.name,
      "gen_ai.request.model": agent.model,
      "gen_ai.conversation.id": agent.conversationId,
      ...(agent.parent ? {} : { "gen_ai.agent.invocation.root": true }),
      ...attrs,
    },
    { kind: SpanKind.INTERNAL, ...(agent.parent ? { parent: agent.parent } : {}), ...(agent.sensitive ? { sensitive: true } : {}) },
  );
}

/** `plan {agent}` (INTERNAL): producing or revising a plan. */
export function startPlanSpan(tracer: Tracer, plan: { readonly agentName?: string; readonly parent?: Span }, attrs: Attributes = {}): Span {
  return tracer.startSpan(
    plan.agentName ? `plan ${plan.agentName}` : "plan",
    { "gen_ai.operation.name": "plan", "gen_ai.agent.name": plan.agentName, ...attrs },
    { kind: SpanKind.INTERNAL, ...(plan.parent ? { parent: plan.parent } : {}) },
  );
}

/** Maps a thrown value to a span error, for callers ending their own spans. */
export function spanErrorFrom(err: unknown): SpanError {
  return errorOf(err);
}
