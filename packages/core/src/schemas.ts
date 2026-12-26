import { z } from "zod";

// ---------- Providers & models ----------
export const ProviderId = z.enum(["ollama", "llamacpp", "lmstudio", "openaiCompat"]);
export type ProviderId = z.infer<typeof ProviderId>;

export const StructuredOutputMode = z.enum(["json_schema", "grammar", "none"]);

export const Capabilities = z.strictObject({
  tools: z.boolean(),
  thinking: z.boolean(),
  structuredOutput: StructuredOutputMode,
  ctxControl: z.boolean(),
  loadUnload: z.boolean(),
  vramIntrospection: z.boolean(),
  streamingToolDeltas: z.enum(["whole", "fragments"]),
  /** Backend accepts the min_p sampler ([MI] p.12 recommends 0.1). */
  minP: z.boolean(),
  /** The engine can download models by name (Ollama /api/pull). */
  pull: z.boolean(),
  /** Backend accepts granular think levels ("low" | "medium" | "high") in addition to booleans. */
  thinkLevels: z.boolean().optional(),
  /** Backend serves dense embeddings (/api/embed or /v1/embeddings). */
  embeddings: z.boolean().optional(),
  /** Backend exposes architecture metadata (/api/show). */
  modelDetails: z.boolean().optional(),
  /**
   * Which JSON-Schema-to-constraint compiler the backend uses. llama.cpp converts schemas to GBNF and silently
   * skips constructs it cannot express (anyOf mixed with properties, nested $ref), so schemas are flattened for it.
   */
  grammarDialect: z.enum(["ollama", "llamacpp-gbnf", "xgrammar"]).optional(),
  /** Backend serves a cross-encoder reranker (llama.cpp /v1/rerank behind --reranking). */
  rerank: z.boolean().optional(),
  /** Backend accepts top_p / top_k / presence_penalty sampler settings. */
  samplers: z.boolean().optional(),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const ModelArchitecture = z.strictObject({
  layers: z.number().int().positive().optional(),
  /** Hybrid attention interval (e.g. Qwen3.8-27B full_attention_interval = 4). */
  fullAttentionInterval: z.number().int().positive().optional(),
  kvHeads: z.number().int().positive().optional(),
  headDim: z.number().int().positive().optional(),
  /**
   * Models where most layers attend only to a sliding window (Gemma): KV heads x head size, summed over the layers that
   * see the whole context and over those that see only the window. Their cache grows far slower than layers x heads says.
   */
  slidingAttention: z.strictObject({ globalWidth: z.number().int().nonnegative(), windowWidth: z.number().int().positive(), window: z.number().int().positive() }).optional(),
  quantization: z.string().optional(),
  bitsPerWeight: z.number().positive().optional(),
  capabilities: z.array(z.string()).optional(),
  /** Thinking settings the engine accepts for this model: on/off and/or named levels (Ollama /api/show `thinking.values`). */
  thinkingLevels: z.array(z.union([z.boolean(), z.string()])).optional(),
  license: z.string().optional(),
});
export type ModelArchitecture = z.infer<typeof ModelArchitecture>;

export const ModelInfo = z.strictObject({
  id: z.string().min(1),
  sizeBytes: z.number().int().nonnegative().optional(),
  contextLength: z.number().int().positive().optional(),
  family: z.string().optional(),
  parameterSize: z.string().optional(),
  quantization: z.string().optional(),
  bitsPerWeight: z.number().positive().optional(),
  capabilities: z.array(z.string()).optional(),
  architecture: ModelArchitecture.optional(),
  /** Empirically safe RULER effective context ceiling ([MI] p.2, 12). */
  rulerEffectiveCtx: z.number().int().positive().optional(),
  qualityWarnings: z.array(z.string()).optional(),
  isEmbeddingOnly: z.boolean().optional(),
  /** Runs on someone else's servers through the local engine (an Ollama cloud model): whatever it is sent leaves this PC. */
  remote: z.boolean().optional(),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

export const ProviderStatus = z.strictObject({
  id: ProviderId,
  label: z.string(),
  baseUrl: z.string(),
  reachable: z.boolean(),
  version: z.string().optional(),
  models: z.array(ModelInfo),
  /** Models can be downloaded from inside the app. */
  canPull: z.boolean(),
  /** The app knows how to start this engine (it is installed in a known place). */
  canStart: z.boolean(),
  warnings: z.array(z.strictObject({ code: z.string(), message: z.string(), fix: z.string().optional() })),
});
export type ProviderStatus = z.infer<typeof ProviderStatus>;

export const ResidentModel = z.strictObject({
  provider: ProviderId,
  model: z.string(),
  numCtx: z.number().int().positive().optional(),
  reportedVramBytes: z.number().int().nonnegative().optional(),
  /** Total size the engine reports for the loaded model, GPU and system memory together. */
  reportedTotalBytes: z.number().nonnegative().optional(),
});
export type ResidentModel = z.infer<typeof ResidentModel>;

export const GpuStatus = z.strictObject({
  name: z.string(),
  usedMb: z.number().nonnegative(),
  totalMb: z.number().positive(),
  utilizationPct: z.number().min(0).max(100).optional(),
  temperatureC: z.number().nonnegative().optional(),
  powerWatts: z.number().nonnegative().optional(),
  powerLimitWatts: z.number().positive().optional(),
  smClockMhz: z.number().nonnegative().optional(),
});
export type GpuStatus = z.infer<typeof GpuStatus>;

export const VramBreakdown = z.strictObject({
  weightsMb: z.number().nonnegative(),
  kvCacheMb: z.number().nonnegative(),
  computeMb: z.number().nonnegative(),
  displayOsMb: z.number().nonnegative(),
  freeMb: z.number().nonnegative(),
  spilloverRisk: z.boolean(),
  kvPrecision: z.enum(["f16", "q8_0", "fp8"]),
});
export type VramBreakdown = z.infer<typeof VramBreakdown>;

export const CoTenancyStatus = z.strictObject({
  kvCacheQuantized: z.boolean(),
  flashAttentionEnabled: z.boolean(),
  runnerPriorityOptimized: z.boolean(),
  spilloverDetected: z.boolean(),
  recommendations: z.array(z.string()),
});
export type CoTenancyStatus = z.infer<typeof CoTenancyStatus>;

export const EngineStatus = z.strictObject({
  resident: z.array(ResidentModel),
  gpu: GpuStatus.nullable(),
  queueDepth: z.number().int().nonnegative(),
  pendingGates: z.number().int().nonnegative(),
  /** Label changes and drafts set aside by scheduled runs, waiting for the user's review. */
  toReview: z.number().int().nonnegative().optional(),
  activeRequest: z.strictObject({ provider: ProviderId, model: z.string(), startedAt: z.string() }).nullable(),
  swap: z.strictObject({ provider: ProviderId, to: z.string(), estMs: z.number().int().nonnegative(), startedAt: z.string() }).nullable(),
  vramBreakdown: VramBreakdown.nullable().optional(),
  coTenancy: CoTenancyStatus.optional(),
});
export type EngineStatus = z.infer<typeof EngineStatus>;

// ---------- Cognitive effort & intelligence telemetry ----------
export const CognitiveEffort = z.enum(["auto", "instant", "balanced", "deep"]);
export type CognitiveEffort = z.infer<typeof CognitiveEffort>;

export const ResolvedEffort = z.enum(["instant", "balanced", "deep"]);
export type ResolvedEffort = z.infer<typeof ResolvedEffort>;

export const ThinkParam = z.union([z.boolean(), z.enum(["low", "medium", "high", "xhigh", "max"])]);
export type ThinkParam = z.infer<typeof ThinkParam>;

export const PalCallSummary = z.strictObject({
  tool: z.enum(["compute_js", "compute_sql"]),
  code: z.string(),
  output: z.string(),
  durationMs: z.number().nonnegative(),
});
export type PalCallSummary = z.infer<typeof PalCallSummary>;

/** One look into the connected Gmail mailbox from chat (read-only: search or read one email). */
export const MailLookup = z.strictObject({
  tool: z.enum(["gmail_search", "gmail_read"]),
  /** The search or the email id, as the model asked for it. */
  detail: z.string(),
  ok: z.boolean(),
  durationMs: z.number().nonnegative(),
});
export type MailLookup = z.infer<typeof MailLookup>;

export const RagCitation = z.strictObject({
  source: z.string(),
  startLine: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  score: z.number(),
  snippet: z.string(),
});
export type RagCitation = z.infer<typeof RagCitation>;

/** Timing breakdown of one turn ("complications" on the receipt dial). All in milliseconds. */
export const ReceiptTimings = z.strictObject({
  queueMs: z.number().nonnegative(),
  swapMs: z.number().nonnegative(),
  prefillMs: z.number().nonnegative(),
  decodeMs: z.number().nonnegative(),
  toolMs: z.number().nonnegative(),
  promptTokens: z.number().int().nonnegative().optional(),
  /** Prompt tokens the engine did not have to re-process (prefix cache hit), when it reports them. */
  cachedPromptTokens: z.number().int().nonnegative().optional(),
});
export type ReceiptTimings = z.infer<typeof ReceiptTimings>;

/** Statements compared with the source passage each rests on (ADR-0022). */
export const ClaimCheckSummary = z.strictObject({
  total: z.number().int().nonnegative(),
  checked: z.number().int().nonnegative(),
  supported: z.number().int().nonnegative(),
  repaired: z.boolean(),
  claims: z.array(
    z.strictObject({
      claim: z.string(),
      passage: z.string(),
      page: z.number().int().nullable(),
      source: z.number().int().nullable(),
      probability: z.number().min(0).max(1),
      supported: z.boolean(),
    }),
  ),
});
export type ClaimCheckSummary = z.infer<typeof ClaimCheckSummary>;

export const IntelligenceReceipt = z.strictObject({
  effortRequested: CognitiveEffort,
  effortResolved: ResolvedEffort,
  effortReason: z.string(),
  thinkingBudgetTokens: z.number().int().nonnegative(),
  thinkingTokensSavedEstimate: z.number().int().nonnegative().optional(),
  oscillationStopped: z.boolean().optional(),
  oscillationReason: z.string().optional(),
  budgetForcedCount: z.number().int().nonnegative().optional(),
  conciseCotApplied: z.boolean().optional(),
  promptSanitizedForThinking: z.boolean().optional(),
  numCtx: z.number().int().positive(),
  rulerSafeCtx: z.number().int().positive(),
  activeHistoryTokens: z.number().int().nonnegative(),
  compactedTurns: z.number().int().nonnegative().optional(),
  divideAndConquerChunks: z.number().int().positive().optional(),
  /** The conversation's attached document, and how it was read for this reply (ADR-0021). */
  document: z
    .strictObject({
      name: z.string(),
      mode: z.enum(["whole", "parts"]),
      partsRead: z.number().int().nonnegative().optional(),
      partsTotal: z.number().int().positive().optional(),
      /** Parts whose notes hit the length limit, so something in them may be missing. */
      partsCut: z.number().int().positive().optional(),
    })
    .optional(),
  /** Earlier drafts the user rewrote were shown to the model as examples (ADR-0025). */
  learnedFromEdits: z.boolean().optional(),
  /** The skill the user had switched on, and which version of its text (ADR-0032). */
  skill: z.strictObject({ id: z.string().uuid(), name: z.string(), version: z.string() }).optional(),
  /** A follow-up was searched for as this standalone question. */
  searchedAs: z.string().optional(),
  /** Statements compared with the source passage each rests on (ADR-0022). "Supported" is a model's reading, not proof. */
  claimCheck: ClaimCheckSummary.optional(),
  palCalls: z.array(PalCallSummary).optional(),
  mailLookups: z.array(MailLookup).optional(),
  codeVerification: z
    .strictObject({
      checkedBlocks: z.number().int().nonnegative(),
      repaired: z.boolean(),
      notes: z.array(z.string()),
    })
    .optional(),
  /** Academic mode: the reply's citations checked against the sources it was given. */
  citationCheck: z
    .strictObject({
      sources: z.number().int().nonnegative(),
      citations: z.number().int().nonnegative(),
      /** Problems still in the final reply (errors and warnings), in plain words. */
      problems: z.array(z.string()),
      repaired: z.boolean(),
    })
    .optional(),
  /** Writing checks (ADR-0020): the limits the user stated, and a summary's figures against the attached document. */
  writingCheck: z
    .strictObject({
      /** The kind of writing the request was read as; null when only a writing style (academic) applied. */
      kind: z.enum(["email", "summary", "prose"]).nullable(),
      /** The limits found in the request, in plain words ("at most 120 words"). */
      constraints: z.array(z.string()),
      /** Figures and page references were checked against the attached document. */
      sourceChecked: z.boolean(),
      /** Problems still in the final reply, in plain words. */
      problems: z.array(z.string()),
      repaired: z.boolean(),
    })
    .optional(),
  rag: z
    .strictObject({
      mode: z.enum(["fts5", "hybrid"]),
      retrieved: z.number().int().nonnegative(),
      cragStatus: z.enum(["grounded", "ambiguous", "abstained"]),
      citations: z.array(RagCitation),
      /** A cross-encoder reranked the fused candidates; its top score fed the CRAG gate. */
      reranked: z.boolean().optional(),
      rerankTopScore: z.number().optional(),
    })
    .optional(),
  /** The reply states names, dates or figures that came only from the model's memory: nothing was looked up (ADR-0027). */
  fromMemory: z.boolean().optional(),
  /** The Movement Profile (sampling + chat conventions) the call used, e.g. "qwen3/thinking@1". */
  profile: z.string().max(80).optional(),
  /** Receipt "complications": where the turn's time went. */
  timings: ReceiptTimings.optional(),
});
export type IntelligenceReceipt = z.infer<typeof IntelligenceReceipt>;

// ---------- Chat ----------
export const ToolCall = z.strictObject({
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
export type ToolCall = z.infer<typeof ToolCall>;

export const ChatMessage = z.strictObject({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string(),
  thinking: z.string().optional(),
  toolCalls: z.array(ToolCall).optional(),
  toolCallId: z.string().optional(),
  toolName: z.string().optional(),
  /** Base64 PNG or JPEG images for a vision model (OCR of scanned pages). */
  images: z.array(z.string().min(1)).max(8).optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ToolSpec = z.strictObject({
  name: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/),
  description: z.string(),
  parameters: z.record(z.string(), z.unknown()),
});
export type ToolSpec = z.infer<typeof ToolSpec>;

export interface ChatRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tools?: readonly ToolSpec[];
  /** JSON Schema the reply must satisfy (structured output). */
  readonly format?: Record<string, unknown>;
  readonly numCtx?: number;
  readonly think?: ThinkParam;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly minP?: number;
  readonly topP?: number;
  readonly topK?: number;
  readonly presencePenalty?: number;
  /** Ask the engine for per-token log-probabilities (non-streaming confidence signal). */
  readonly logprobs?: boolean;
  /** With `logprobs`: also return this many alternatives for each token (read for one-token answers). */
  readonly topLogprobs?: number;
  /** Fixed sampling seed, so a bench can repeat a run. */
  readonly seed?: number;
  readonly keepAlive?: string;
  /** False: the engine must refuse a prompt that is too long. Ollama otherwise drops the oldest messages without saying so. */
  readonly truncate?: boolean;
  /** Only plain chat sets this, for a model the user picked: without it a provider refuses a model that runs elsewhere. */
  readonly allowRemote?: boolean;
}

export const DoneReason = z.enum(["stop", "length", "tool_calls", "aborted", "error"]);
export type DoneReason = z.infer<typeof DoneReason>;

export const UsageStats = z.strictObject({
  promptTokens: z.number().int().nonnegative().optional(),
  completionTokens: z.number().int().nonnegative().optional(),
  tokensPerSecond: z.number().nonnegative().optional(),
  prefillTokensPerSecond: z.number().nonnegative().optional(),
  loadDurationMs: z.number().nonnegative().optional(),
  totalDurationMs: z.number().nonnegative().optional(),
  /** The reply stopped at the token cap rather than finishing. */
  truncated: z.boolean().optional(),
  promptEvalMs: z.number().nonnegative().optional(),
  evalMs: z.number().nonnegative().optional(),
  /** Prompt tokens served from the engine prefix cache (llama.cpp timings.cache_n), when reported. */
  cachedPromptTokens: z.number().int().nonnegative().optional(),
  /** Mean natural-log probability per generated token, when the engine returned logprobs. */
  meanLogprob: z.number().optional(),
  /** The likeliest candidates for the FIRST generated token, when `topLogprobs` was asked for. */
  firstTokenOptions: z.array(z.strictObject({ token: z.string(), logprob: z.number() })).optional(),
});
export type UsageStats = z.infer<typeof UsageStats>;

/** The one normalized stream every provider adapter emits. */
export const ChatEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), delta: z.string() }),
  z.strictObject({ type: z.literal("thinking"), delta: z.string() }),
  z.strictObject({ type: z.literal("toolCall"), call: ToolCall }),
  /** The model tried to call a tool but its arguments could not be parsed or repaired. Fed back as a tool error. */
  z.strictObject({ type: z.literal("toolCallInvalid"), id: z.string(), name: z.string(), raw: z.string(), error: z.string() }),
  z.strictObject({ type: z.literal("usage"), usage: UsageStats }),
  z.strictObject({ type: z.literal("done"), reason: DoneReason }),
]);
export type ChatEvent = z.infer<typeof ChatEvent>;

// ---------- Persistence-facing records ----------
export const ConversationId = z.string().uuid().brand<"ConversationId">();
export type ConversationId = z.infer<typeof ConversationId>;
export const MessageId = z.string().uuid().brand<"MessageId">();
export type MessageId = z.infer<typeof MessageId>;

export const ConversationLedger = z.strictObject({
  goal: z.string().max(600).optional(),
  constraints: z.array(z.string().max(400)),
  verifiedFacts: z.array(z.string().max(400)),
  decisions: z.array(z.string().max(400)),
  compactedCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
  /** Standing rules in the user's own words, read by the model from messages up to `rulesReadThrough` (ADR-0035). */
  rules: z.array(z.string().max(400)).optional(),
  /** When the last user message read for rules was written. */
  rulesReadThrough: z.string().optional(),
});
export type ConversationLedger = z.infer<typeof ConversationLedger>;

export const Conversation = z.strictObject({
  id: ConversationId,
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ledger: ConversationLedger.nullable().optional(),
});
export type Conversation = z.infer<typeof Conversation>;

/** The document attached to a conversation, without its text. It stays until the user removes it. */
export const ConversationDocument = z.strictObject({
  name: z.string(),
  chars: z.number().int().nonnegative(),
  addedAt: z.string(),
});
export type ConversationDocument = z.infer<typeof ConversationDocument>;

export const MessageStatus = z.enum(["complete", "streaming", "error", "aborted"]);
export type MessageStatus = z.infer<typeof MessageStatus>;

export const StoredMessage = z.strictObject({
  id: MessageId,
  conversationId: ConversationId,
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  thinking: z.string().nullable(),
  provider: ProviderId.nullable(),
  model: z.string().nullable(),
  status: MessageStatus,
  usage: UsageStats.nullable(),
  error: z.string().nullable(),
  createdAt: z.string(),
  receipt: IntelligenceReceipt.nullable().optional(),
});
export type StoredMessage = z.infer<typeof StoredMessage>;

// ---------- API payloads (validated at the server boundary) ----------
export const CreateConversationBody = z.strictObject({ title: z.string().trim().max(200).optional() });

export const ChatAttachment = z.strictObject({
  name: z.string().trim().min(1).max(200),
  content: z.string().min(1).max(800_000),
});
export type ChatAttachment = z.infer<typeof ChatAttachment>;

/** A document's text, extracted on the server (PDFs), ready to attach to a message. */
export const ExtractedDocument = z.strictObject({
  text: z.string(),
  numPages: z.number().int().nonnegative(),
  scannedPages: z.array(z.number().int().positive()),
  truncated: z.boolean(),
  title: z.string().nullable(),
  /** Pages that seem to hold a table whose layout the text layer lost, and that haven't been read as tables yet. */
  tablePages: z.array(z.number().int().positive()),
  /** Scanned pages whose text came from OCR (a vision model's reading: check numbers and names). */
  ocrPages: z.array(z.number().int().positive()),
  /** The installed vision model OCR would use, or null when none is installed. */
  ocrModel: z.string().nullable(),
});
export type ExtractedDocument = z.infer<typeof ExtractedDocument>;

/** Streamed while scanned pages are read: progress per page, then the finished document. */
export const DocumentOcrEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("progress"), done: z.number().int().nonnegative(), total: z.number().int().nonnegative(), model: z.string() }),
  z.strictObject({ type: z.literal("done"), document: ExtractedDocument }),
  z.strictObject({ type: z.literal("error"), message: z.string() }),
]);
export type DocumentOcrEvent = z.infer<typeof DocumentOcrEvent>;

export const SendMessageBody = z.strictObject({
  content: z.string().trim().min(1, "Message is empty").max(200_000),
  provider: ProviderId,
  model: z.string().min(1).max(200),
  think: z.boolean().optional(),
  effort: CognitiveEffort.optional(),
  numCtx: z.number().int().min(512).max(1_048_576).optional(),
  enablePal: z.boolean().optional(),
  verifyCode: z.boolean().optional(),
  workspaceId: z.string().uuid().optional(),
  attachment: ChatAttachment.optional(),
  /** academic_ieee: cite only the given sources in IEEE style, checked after the reply (ADR-0012). */
  writingMode: z.enum(["academic_ieee"]).optional(),
  /** A skill the user switched on for this message (ADR-0032). */
  skillId: z.string().uuid().optional(),
});
export type SendMessageBody = z.infer<typeof SendMessageBody>;

/** The user's correction of one claim-check verdict: is the statement supported by its source or not? */
export const ClaimVerdictBody = z.strictObject({
  messageId: MessageId,
  claim: z.string().min(1).max(600),
  supported: z.boolean(),
});
export type ClaimVerdictBody = z.infer<typeof ClaimVerdictBody>;

export const ListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().optional(),
});

/** A chat search answers with at most this many chats, the best first. */
export const SEARCH_CHATS = 40;

/** A chat found by its title, its document's name or what was said in it. */
export const ChatHit = z.strictObject({
  conversation: Conversation,
  /** The best matching message; null when only the title or the document's name matched. */
  message: z
    .strictObject({
      id: MessageId,
      role: z.enum(["user", "assistant"]),
      createdAt: z.string(),
      /** The matching line, cut into pieces; `hit` marks the words that were searched for. */
      snippet: z.array(z.strictObject({ text: z.string(), hit: z.boolean() })),
    })
    .nullable(),
  /** The attached document's name, when that is what matched. */
  document: z.string().nullable(),
});
export type ChatHit = z.infer<typeof ChatHit>;
export const ChatSearchQuery = z.strictObject({ q: z.string().trim().min(1).max(200) });

/** Server-sent events on POST /api/conversations/:id/messages. */
export const ChatStreamEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("accepted"), userMessage: StoredMessage, assistantMessageId: MessageId }),
  z.strictObject({ type: z.literal("queued"), position: z.number().int().nonnegative() }),
  z.strictObject({ type: z.literal("started") }),
  z.strictObject({ type: z.literal("notice"), code: z.string(), message: z.string() }),
  z.strictObject({ type: z.literal("pal"), call: PalCallSummary }),
  z.strictObject({ type: z.literal("mail"), lookup: MailLookup }),
  z.strictObject({ type: z.literal("rag"), mode: z.enum(["fts5", "hybrid"]), cragStatus: z.enum(["grounded", "ambiguous", "abstained"]), citations: z.array(RagCitation) }),
  z.strictObject({ type: z.literal("verification"), status: z.enum(["checking", "repaired", "verified"]), detail: z.string() }),
  z.strictObject({ type: z.literal("text"), delta: z.string() }),
  z.strictObject({ type: z.literal("thinking"), delta: z.string() }),
  z.strictObject({ type: z.literal("usage"), usage: UsageStats }),
  z.strictObject({ type: z.literal("done"), message: StoredMessage }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEvent>;

// ---------- Shared estimates ----------
/** Load-time estimate from model size, fitted to measurements on an RTX 5090 Laptop (8B ≈ 4 s, 27B ≈ 9 s). */
export function estimateLoadMs(sizeBytes: number | undefined): number {
  return Math.round(1_500 + (sizeBytes ?? 8e9) / 2.4e6);
}

// ---------- Model downloads ----------
/** Ollama names: library ("qwen3:8b"), namespaced ("user/model:tag") or Hugging Face ("hf.co/org/repo:Q4_K_M"). */
export const ModelName = z
  .string()
  .trim()
  .min(1, "Enter a model name")
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._\-]*(\/[a-zA-Z0-9._\-]+)*(:[a-zA-Z0-9._\-]+)?$/, "Use a name like qwen3:14b or hf.co/org/repo:Q4_K_M");

/** One progress update from an engine's download stream. */
export interface PullProgress {
  readonly status: string;
  readonly digest?: string;
  readonly totalBytes?: number;
  readonly completedBytes?: number;
}

export const DownloadStatus = z.enum(["starting", "downloading", "verifying", "done", "failed", "cancelled"]);
export type DownloadStatus = z.infer<typeof DownloadStatus>;

export const Download = z.strictObject({
  id: z.string().uuid(),
  provider: ProviderId,
  model: z.string(),
  status: DownloadStatus,
  completedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative().nullable(),
  bytesPerSec: z.number().nonnegative().nullable(),
  /** Advice shown next to the progress, e.g. "won't fit in GPU memory" or low disk space. */
  warnings: z.array(z.string()),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type Download = z.infer<typeof Download>;

export const StartDownloadBody = z.strictObject({ provider: ProviderId, model: ModelName });
