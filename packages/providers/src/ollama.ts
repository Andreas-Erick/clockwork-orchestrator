import { z } from "zod";
import {
  AppError,
  isCloudModelName,
  remoteModelMessage,
  type Capabilities,
  type ChatEvent,
  type ChatMessage,
  type ChatRequest,
  type ModelArchitecture,
  type ModelInfo,
  type ModelProvider,
  type ProviderConfig,
  type PullProgress,
  type ResidentModel,
} from "@co/core";
import {
  FIRST_BYTE_TIMEOUT_MS,
  PROBE_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
  parseJsonLine,
  readErrorBody,
  readLines,
} from "./http.ts";

export const OLLAMA_DEFAULT_URL = "http://127.0.0.1:11434";

// Backend payloads: validated, unknown fields tolerated (version-specific fields exist).
const VersionRes = z.looseObject({ version: z.string() });
const TagsRes = z.looseObject({
  models: z.array(
    z.looseObject({
      name: z.string(),
      size: z.number().optional(),
      // Set when the model runs on Ollama's servers and only a stub is on disk.
      remote_model: z.string().optional(),
      remote_host: z.string().optional(),
      details: z
        .looseObject({
          family: z.string().optional(),
          parameter_size: z.string().optional(),
          quantization_level: z.string().optional(),
        })
        .optional(),
    }),
  ),
});
const PsRes = z.looseObject({
  models: z.array(z.looseObject({ name: z.string(), size: z.number().optional(), size_vram: z.number().optional(), context_length: z.number().optional() })),
});
const ShowRes = z.looseObject({
  license: z.string().optional(),
  capabilities: z.array(z.string()).optional(),
  details: z.looseObject({ quantization_level: z.string().optional() }).optional(),
  model_info: z.record(z.string(), z.unknown()).optional(),
  thinking: z.looseObject({ values: z.array(z.union([z.boolean(), z.string()])).optional() }).nullish(),
});
const EmbedRes = z.looseObject({
  embeddings: z.array(z.array(z.number())),
});
const ChatChunk = z.looseObject({
  error: z.string().optional(),
  message: z
    .looseObject({
      content: z.string().optional(),
      thinking: z.string().optional(),
      tool_calls: z
        .array(z.looseObject({ function: z.looseObject({ name: z.string(), arguments: z.record(z.string(), z.unknown()) }) }))
        .optional(),
    })
    .optional(),
  done: z.boolean().optional(),
  done_reason: z.string().optional(),
  logprobs: z.array(z.looseObject({ logprob: z.number(), top_logprobs: z.array(z.looseObject({ token: z.string(), logprob: z.number() })).nullish() })).nullish(),
  prompt_eval_count: z.number().optional(),
  prompt_eval_cached_count: z.number().int().nonnegative().optional(),
  prompt_eval_duration: z.number().optional(),
  eval_count: z.number().optional(),
  eval_duration: z.number().optional(),
  load_duration: z.number().optional(),
  total_duration: z.number().optional(),
});

const PullChunk = z.looseObject({
  status: z.string().optional(),
  digest: z.string().optional(),
  total: z.number().optional(),
  completed: z.number().optional(),
  error: z.string().optional(),
});
/** A download may pause between layers while Ollama verifies; allow long gaps before calling it stalled. */
const PULL_IDLE_TIMEOUT_MS = 5 * 60_000;

const NS_PER_MS = 1_000_000;
/** Below this many freshly read tokens, a tokens-per-second figure says nothing about the GPU. */
const MIN_PREFILL_SAMPLE = 256;
/**
 * Without these Ollama gives a search model its default context (32K on a 24 GB card, several GB of cache), which can
 * push the chat model out, and unloads it after 5 minutes. Passages are about 4,000 characters.
 */
const EMBED_NUM_CTX = 4_096;
const EMBED_KEEP_ALIVE = "15m";

const CAPABILITIES: Capabilities = {
  tools: true,
  thinking: true,
  structuredOutput: "json_schema",
  ctxControl: true,
  loadUnload: true,
  vramIntrospection: true,
  streamingToolDeltas: "whole",
  minP: true,
  pull: true,
  thinkLevels: true,
  embeddings: true,
  modelDetails: true,
  samplers: true,
  grammarDialect: "ollama",
};

function toOllamaMessage(message: ChatMessage): Record<string, unknown> {
  return {
    role: message.role,
    content: message.content,
    ...(message.thinking ? { thinking: message.thinking } : {}),
    ...(message.toolCalls
      ? { tool_calls: message.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) }
      : {}),
    ...(message.toolName ? { tool_name: message.toolName } : {}),
    ...(message.images?.length ? { images: message.images } : {}),
  };
}

export function buildOllamaChatBody(request: ChatRequest): Record<string, unknown> {
  const options: Record<string, number> = {};
  if (request.numCtx !== undefined) options["num_ctx"] = request.numCtx;
  if (request.temperature !== undefined) options["temperature"] = request.temperature;
  if (request.maxTokens !== undefined) options["num_predict"] = request.maxTokens;
  if (request.minP !== undefined) options["min_p"] = request.minP;
  if (request.topP !== undefined) options["top_p"] = request.topP;
  if (request.topK !== undefined) options["top_k"] = request.topK;
  if (request.presencePenalty !== undefined) options["presence_penalty"] = request.presencePenalty;
  if (request.seed !== undefined) options["seed"] = request.seed;
  return {
    model: request.model,
    messages: request.messages.map(toOllamaMessage),
    stream: true,
    ...(request.tools?.length
      ? { tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
      : {}),
    ...(request.format ? { format: request.format } : {}),
    ...(request.think !== undefined ? { think: request.think } : {}),
    ...(request.keepAlive ? { keep_alive: request.keepAlive } : {}),
    ...(request.truncate !== undefined ? { truncate: request.truncate } : {}),
    ...(request.logprobs ? { logprobs: true, ...(request.topLogprobs ? { top_logprobs: request.topLogprobs } : {}) } : {}),
    ...(Object.keys(options).length ? { options } : {}),
  };
}

function mapDoneReason(reason: string | undefined, sawToolCalls: boolean): "stop" | "length" | "tool_calls" {
  if (sawToolCalls) return "tool_calls";
  return reason === "length" ? "length" : "stop";
}

function findNumericInfo(info: Record<string, unknown>, suffix: string): number | undefined {
  for (const [k, v] of Object.entries(info)) {
    if ((k === suffix || k.endsWith(`.${suffix}`)) && typeof v === "number" && Number.isFinite(v) && v > 0) {
      return v;
    }
  }
  return undefined;
}

/** Per-layer head counts and window flags, as Gemma's model files give them. Undefined for other models. */
function slidingAttention(info: Record<string, unknown>): ModelArchitecture["slidingAttention"] {
  const list = (suffix: string) => Object.entries(info).find(([k, v]) => k.endsWith(`.${suffix}`) && Array.isArray(v))?.[1] as unknown[] | undefined;
  const pattern = list("attention.sliding_window_pattern");
  const window = findNumericInfo(info, "attention.sliding_window");
  const dim = findNumericInfo(info, "attention.key_length");
  if (!pattern || !window || !dim) return undefined;
  const windowDim = findNumericInfo(info, "attention.key_length_swa") ?? dim;
  const heads = list("attention.head_count_kv");
  const sameHeads = findNumericInfo(info, "attention.head_count_kv");
  let globalWidth = 0;
  let windowWidth = 0;
  for (const [i, sliding] of pattern.entries()) {
    const h = heads?.[i] ?? sameHeads;
    if (typeof h !== "number") return undefined;
    if (sliding === true) windowWidth += h * windowDim;
    else globalWidth += h * dim;
  }
  return windowWidth > 0 ? { globalWidth: Math.round(globalWidth), windowWidth: Math.round(windowWidth), window: Math.round(window) } : undefined;
}

function detectLicenseName(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (/apache\s+license[\s\S]{0,40}2\.0/i.test(raw)) return "Apache-2.0";
  if (/\bMIT\s+License\b|Permission is hereby granted, free of charge/i.test(raw)) return "MIT";
  const firstLine = raw.trim().split(/\r?\n/)[0]?.trim();
  return firstLine ? firstLine.slice(0, 48) : undefined;
}

export function parseOllamaShowArchitecture(raw: z.infer<typeof ShowRes>): ModelArchitecture {
  const info = raw.model_info ?? {};
  const layers = findNumericInfo(info, "block_count");
  const fullAttentionInterval = findNumericInfo(info, "full_attention_interval");
  const kvHeads = findNumericInfo(info, "attention.head_count_kv") ?? findNumericInfo(info, "attention.head_count");
  const explicitHeadDim = findNumericInfo(info, "attention.key_length");
  const embLen = findNumericInfo(info, "embedding_length");
  const qHeads = findNumericInfo(info, "attention.head_count");
  const headDim = explicitHeadDim ?? (embLen && qHeads ? Math.round(embLen / qHeads) : undefined);
  const license = detectLicenseName(raw.license);
  const sliding = slidingAttention(info);
  return {
    ...(sliding ? { slidingAttention: sliding } : {}),
    ...(layers ? { layers: Math.round(layers) } : {}),
    ...(fullAttentionInterval ? { fullAttentionInterval: Math.round(fullAttentionInterval) } : {}),
    ...(kvHeads ? { kvHeads: Math.round(kvHeads) } : {}),
    ...(headDim ? { headDim: Math.round(headDim) } : {}),
    ...(raw.details?.quantization_level ? { quantization: raw.details.quantization_level } : {}),
    ...(raw.capabilities?.length ? { capabilities: raw.capabilities } : {}),
    ...(raw.thinking?.values?.length ? { thinkingLevels: raw.thinking.values } : {}),
    ...(license ? { license } : {}),
  };
}

export interface OllamaConfig extends ProviderConfig {
  /**
   * Output size for /api/embed (Ollama `dimensions`). Only for Matryoshka-trained embedders (EmbeddingGemma,
   * Qwen3-Embedding, nomic-embed v1.5) that stay accurate when truncated; unset keeps the model's full vector.
   */
  readonly embedDimensions?: number;
}

export function createOllamaProvider(config: OllamaConfig): ModelProvider {
  const baseUrl = (config.baseUrl ?? OLLAMA_DEFAULT_URL).replace(/\/$/, "");

  async function getJson<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const res = await fetchWithTimeout(`${baseUrl}${path}`, {}, { timeoutMs, signal });
    if (!res.ok) throw new AppError("engine_error", `Ollama ${path}: ${await readErrorBody(res)}`);
    const parsed = schema.safeParse(await res.json());
    if (!parsed.success) throw new AppError("engine_error", `Ollama ${path} returned an unexpected shape`, { cause: parsed.error });
    return parsed.data;
  }

  /** Every listed model, and whether it runs on Ollama's servers. */
  const runsElsewhere = new Map<string, boolean>();

  async function listTags(signal: AbortSignal): Promise<z.infer<typeof TagsRes>["models"]> {
    const { models } = await getJson("/api/tags", TagsRes, signal);
    runsElsewhere.clear();
    for (const m of models) runsElsewhere.set(m.name, Boolean(m.remote_host || m.remote_model) || isCloudModelName(m.name));
    return models;
  }

  /**
   * The one place every request passes: text for a model that runs on Ollama's servers is refused before anything is
   * sent, unless the caller says the user chose that. A name not seen yet is looked up, so a renamed cloud model
   * can't pass for a local one.
   */
  async function refuseRemote(model: string, signal: AbortSignal): Promise<void> {
    if (!isCloudModelName(model) && !runsElsewhere.has(model)) await listTags(signal);
    // Ollama also accepts a name without its ":latest" tag.
    if (isCloudModelName(model) || (runsElsewhere.get(model) ?? runsElsewhere.get(`${model}:latest`))) throw new AppError("forbidden", remoteModelMessage(model));
  }

  return {
    id: "ollama",
    label: "Ollama",
    baseUrl,

    async detect(signal) {
      try {
        const { version } = await getJson("/api/version", VersionRes, signal, PROBE_TIMEOUT_MS);
        return { reachable: true, version, warnings: [] };
      } catch (err) {
        if (signal.aborted) throw err;
        return { reachable: false, warnings: [] };
      }
    },

    async listModels(signal) {
      const models = await listTags(signal);
      return models.map(
        (m): ModelInfo => ({
          id: m.name,
          ...(m.size !== undefined ? { sizeBytes: m.size } : {}),
          ...(m.details?.family ? { family: m.details.family } : {}),
          ...(m.details?.parameter_size ? { parameterSize: m.details.parameter_size } : {}),
          ...(m.details?.quantization_level ? { quantization: m.details.quantization_level } : {}),
          ...(runsElsewhere.get(m.name) ? { remote: true } : {}),
        }),
      );
    },

    capabilities: () => CAPABILITIES,

    async *chat(request, signal): AsyncGenerator<ChatEvent> {
      if (!request.allowRemote) await refuseRemote(request.model, signal);
      const res = await fetchWithTimeout(
        `${baseUrl}/api/chat`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(buildOllamaChatBody(request)) },
        { timeoutMs: FIRST_BYTE_TIMEOUT_MS, signal, scope: "headers" },
      );
      if (!res.ok || !res.body) throw new AppError("engine_error", `Ollama: ${await readErrorBody(res)}`);

      let sawToolCalls = false;
      let callIndex = 0;
      let logprobSum = 0;
      let logprobCount = 0;
      let firstTokenOptions: { token: string; logprob: number }[] | undefined;
      for await (const line of readLines(res.body, signal)) {
        const parsed = ChatChunk.safeParse(parseJsonLine(line, "Ollama"));
        if (!parsed.success) throw new AppError("engine_error", "Ollama sent an unexpected chunk", { cause: parsed.error });
        const chunk = parsed.data;
        if (chunk.error) throw new AppError("engine_error", `Ollama: ${chunk.error}`);
        for (const lp of chunk.logprobs ?? []) {
          logprobSum += lp.logprob;
          logprobCount++;
          if (logprobCount === 1 && lp.top_logprobs?.length) firstTokenOptions = lp.top_logprobs.map((t) => ({ token: t.token, logprob: t.logprob }));
        }
        if (chunk.message?.thinking) yield { type: "thinking", delta: chunk.message.thinking };
        if (chunk.message?.content) yield { type: "text", delta: chunk.message.content };
        for (const call of chunk.message?.tool_calls ?? []) {
          sawToolCalls = true;
          yield { type: "toolCall", call: { id: `call_${callIndex++}`, name: call.function.name, arguments: call.function.arguments } };
        }
        if (chunk.done) {
          const evalMs = chunk.eval_duration !== undefined ? chunk.eval_duration / NS_PER_MS : undefined;
          const promptEvalMs = chunk.prompt_eval_duration !== undefined ? chunk.prompt_eval_duration / NS_PER_MS : undefined;
          // The duration covers only tokens that weren't already cached, so the speed must leave the cached ones out.
          const cached = chunk.prompt_eval_cached_count ?? 0;
          const freshTokens = (chunk.prompt_eval_count ?? 0) - cached;
          const prefillMeasurable = cached === 0 || freshTokens >= MIN_PREFILL_SAMPLE;
          yield {
            type: "usage",
            usage: {
              ...(chunk.prompt_eval_count !== undefined ? { promptTokens: chunk.prompt_eval_count } : {}),
              ...(chunk.eval_count !== undefined ? { completionTokens: chunk.eval_count } : {}),
              ...(chunk.eval_count !== undefined && evalMs ? { tokensPerSecond: chunk.eval_count / (evalMs / 1000) } : {}),
              ...(chunk.prompt_eval_count !== undefined && promptEvalMs && promptEvalMs > 0 && prefillMeasurable
                ? { prefillTokensPerSecond: freshTokens / (promptEvalMs / 1000) }
                : {}),
              ...(chunk.load_duration !== undefined ? { loadDurationMs: chunk.load_duration / NS_PER_MS } : {}),
              ...(chunk.total_duration !== undefined ? { totalDurationMs: chunk.total_duration / NS_PER_MS } : {}),
              ...(promptEvalMs !== undefined ? { promptEvalMs } : {}),
              ...(evalMs !== undefined ? { evalMs } : {}),
              ...(chunk.prompt_eval_cached_count !== undefined ? { cachedPromptTokens: chunk.prompt_eval_cached_count } : {}),
              ...(firstTokenOptions ? { firstTokenOptions } : {}),
              ...(logprobCount > 0 ? { meanLogprob: logprobSum / logprobCount } : {}),
            },
          };
          yield { type: "done", reason: mapDoneReason(chunk.done_reason, sawToolCalls) };
          return;
        }
      }
      throw new AppError("engine_error", "Ollama closed the stream before finishing");
    },

    async loaded(signal) {
      const ps = await getJson("/api/ps", PsRes, signal, PROBE_TIMEOUT_MS * 2);
      return ps.models.map(
        (m): ResidentModel => ({
          provider: "ollama",
          model: m.name,
          ...(m.context_length !== undefined ? { numCtx: m.context_length } : {}),
          ...(m.size_vram !== undefined ? { reportedVramBytes: m.size_vram } : {}),
          ...(m.size !== undefined ? { reportedTotalBytes: m.size } : {}),
        }),
      );
    },

    async showModel(model, signal) {
      try {
        const res = await fetchWithTimeout(
          `${baseUrl}/api/show`,
          { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }) },
          { timeoutMs: PROBE_TIMEOUT_MS * 3, signal },
        );
        if (!res.ok) {
          await res.body?.cancel();
          return null;
        }
        const parsed = ShowRes.safeParse(await res.json());
        return parsed.success ? parseOllamaShowArchitecture(parsed.data) : null;
      } catch (err) {
        if (signal.aborted) throw err;
        return null;
      }
    },

    async embed(model, inputs, signal) {
      await refuseRemote(model, signal);
      const res = await fetchWithTimeout(
        `${baseUrl}/api/embed`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, input: inputs, options: { num_ctx: EMBED_NUM_CTX }, keep_alive: EMBED_KEEP_ALIVE, ...(config.embedDimensions !== undefined ? { dimensions: config.embedDimensions } : {}) }) },
        { timeoutMs: REQUEST_TIMEOUT_MS * 2, signal },
      );
      if (!res.ok) throw new AppError("engine_error", `Ollama /api/embed: ${await readErrorBody(res)}`);
      const parsed = EmbedRes.safeParse(await res.json());
      if (!parsed.success) throw new AppError("engine_error", "Ollama /api/embed returned an unexpected shape", { cause: parsed.error });
      return parsed.data.embeddings;
    },

    async *pull(model, signal): AsyncGenerator<PullProgress> {
      const res = await fetchWithTimeout(
        `${baseUrl}/api/pull`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, stream: true }) },
        { timeoutMs: REQUEST_TIMEOUT_MS * 3, signal, scope: "headers" },
      );
      if (!res.ok || !res.body) throw new AppError("engine_error", `Ollama: ${await readErrorBody(res)}`);
      for await (const line of readLines(res.body, signal, PULL_IDLE_TIMEOUT_MS)) {
        const parsed = PullChunk.safeParse(parseJsonLine(line, "Ollama"));
        if (!parsed.success) throw new AppError("engine_error", "Ollama sent an unexpected download update", { cause: parsed.error });
        const c = parsed.data;
        if (c.error) throw new AppError("engine_error", c.error.includes("file does not exist") || c.error.includes("not found") ? `Ollama has no model called "${model}". Check the name on ollama.com/library.` : `Ollama: ${c.error}`);
        yield {
          status: c.status ?? "",
          ...(c.digest ? { digest: c.digest } : {}),
          ...(c.total !== undefined ? { totalBytes: c.total } : {}),
          ...(c.completed !== undefined ? { completedBytes: c.completed } : {}),
        };
        if (c.status === "success") return;
      }
      throw new AppError("engine_error", "Ollama closed the download before it finished");
    },

    async unload(model, signal) {
      const res = await fetchWithTimeout(
        `${baseUrl}/api/generate`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, keep_alive: 0 }) },
        { timeoutMs: REQUEST_TIMEOUT_MS, signal },
      );
      if (!res.ok) throw new AppError("engine_error", `Ollama unload: ${await readErrorBody(res)}`);
      await res.body?.cancel();
    },
  };
}
