import { z } from "zod";
import {
  AppError,
  type Capabilities,
  type ChatEvent,
  type ChatMessage,
  type ChatRequest,
  type ModelProvider,
  type ProviderConfig,
  type ProviderId,
} from "@co/core";
import { FIRST_BYTE_TIMEOUT_MS, PROBE_TIMEOUT_MS, REQUEST_TIMEOUT_MS, fetchWithTimeout, parseJsonLine, readErrorBody, readSseData } from "./http.ts";
import { ToolCallAccumulator } from "./tool-calls.ts";

const ModelsRes = z.looseObject({ data: z.array(z.looseObject({ id: z.string() })) });
const EmbeddingsRes = z.looseObject({
  data: z.array(z.looseObject({ index: z.number().int().optional(), embedding: z.array(z.number()) })),
});
/**
 * llama.cpp /v1/rerank (README): the Jina shape `{ results: [{ index, relevance_score }] }` when the request carries
 * `documents`, or a bare TEI array `[{ index, score }]`. Scores are probabilities in [0, 1].
 */
const RerankRes = z.union([
  z.looseObject({ results: z.array(z.looseObject({ index: z.number().int().nonnegative(), relevance_score: z.number() })) }),
  z.array(z.looseObject({ index: z.number().int().nonnegative(), score: z.number() })),
]);
const StreamChunk = z.looseObject({
  choices: z
    .array(
      z.looseObject({
        delta: z
          .looseObject({
            content: z.string().nullish(),
            reasoning_content: z.string().nullish(),
            tool_calls: z
              .array(
                z.looseObject({
                  index: z.number().int(),
                  id: z.string().nullish(),
                  function: z.looseObject({ name: z.string().nullish(), arguments: z.string().nullish() }).optional(),
                }),
              )
              .nullish(),
          })
          .optional(),
        finish_reason: z.string().nullish(),
        logprobs: z.looseObject({ content: z.array(z.looseObject({ logprob: z.number(), top_logprobs: z.array(z.looseObject({ token: z.string(), logprob: z.number() })).nullish() })).nullish() }).nullish(),
      }),
    )
    .optional(),
  usage: z.looseObject({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).nullish(),
  /** llama.cpp server extension (tools/server/README.md): prompt_ms / predicted_ms / cache_n = prefix-cache reuse. */
  timings: z
    .looseObject({
      predicted_per_second: z.number().optional(),
      prompt_per_second: z.number().optional(),
      prompt_ms: z.number().nonnegative().optional(),
      predicted_ms: z.number().nonnegative().optional(),
      cache_n: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

export interface OpenAiCompatSpec {
  readonly id: ProviderId;
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly capabilities: Capabilities;
}

/** JPEG base64 starts with "/9j/" (FF D8 FF); everything else sent here is PNG. */
const imageMime = (b64: string) => (b64.startsWith("/9j/") ? "image/jpeg" : "image/png");

function toOpenAiMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", content: message.content, tool_call_id: message.toolCallId ?? "" };
  }
  return {
    role: message.role,
    // OpenAI-style vision: the text and each image as typed content parts.
    content: message.images?.length
      ? [{ type: "text", text: message.content }, ...message.images.map((b64) => ({ type: "image_url", image_url: { url: `data:${imageMime(b64)};base64,${b64}` } }))]
      : message.content,
    ...(message.toolCalls
      ? {
          tool_calls: message.toolCalls.map((c) => ({
            id: c.id,
            type: "function",
            function: { name: c.name, arguments: JSON.stringify(c.arguments) },
          })),
        }
      : {}),
  };
}

export function buildOpenAiChatBody(request: ChatRequest): Record<string, unknown> {
  return {
    model: request.model,
    messages: request.messages.map(toOpenAiMessage),
    stream: true,
    stream_options: { include_usage: true },
    ...(request.tools?.length
      ? { tools: request.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })) }
      : {}),
    ...(request.format ? { response_format: { type: "json_schema", json_schema: { name: "reply", schema: request.format, strict: true } } } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    ...(request.minP !== undefined ? { min_p: request.minP } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.topK !== undefined ? { top_k: request.topK } : {}),
    ...(request.presencePenalty !== undefined ? { presence_penalty: request.presencePenalty } : {}),
    ...(request.logprobs ? { logprobs: true, ...(request.topLogprobs ? { top_logprobs: request.topLogprobs } : {}) } : {}),
    ...(request.seed !== undefined ? { seed: request.seed } : {}),
    ...(typeof request.think === "string" ? { reasoning_effort: request.think } : {}),
  };
}

/** One adapter for every backend that speaks /v1/chat/completions (llama.cpp, LM Studio, vLLM, others). */
export function createOpenAiCompatProvider(spec: OpenAiCompatSpec, config: ProviderConfig): ModelProvider {
  const baseUrl = (config.baseUrl ?? spec.defaultBaseUrl).replace(/\/$/, "");

  async function listModelIds(signal: AbortSignal, timeoutMs: number): Promise<string[]> {
    const res = await fetchWithTimeout(`${baseUrl}/v1/models`, {}, { timeoutMs, signal });
    if (!res.ok) throw new AppError("engine_error", `${spec.label} /v1/models: ${await readErrorBody(res)}`);
    const parsed = ModelsRes.safeParse(await res.json());
    if (!parsed.success) throw new AppError("engine_error", `${spec.label} /v1/models returned an unexpected shape`, { cause: parsed.error });
    return parsed.data.data.map((m) => m.id);
  }

  return {
    id: spec.id,
    label: spec.label,
    baseUrl,

    async detect(signal) {
      try {
        await listModelIds(signal, PROBE_TIMEOUT_MS);
        return { reachable: true, warnings: [] };
      } catch (err) {
        if (signal.aborted) throw err;
        return { reachable: false, warnings: [] };
      }
    },

    async listModels(signal) {
      return (await listModelIds(signal, REQUEST_TIMEOUT_MS)).map((id) => ({ id }));
    },

    capabilities: () => spec.capabilities,

    async *chat(request, signal): AsyncGenerator<ChatEvent> {
      const res = await fetchWithTimeout(
        `${baseUrl}/v1/chat/completions`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(buildOpenAiChatBody(request)) },
        { timeoutMs: FIRST_BYTE_TIMEOUT_MS, signal, scope: "headers" },
      );
      if (!res.ok || !res.body) throw new AppError("engine_error", `${spec.label}: ${await readErrorBody(res)}`);

      const toolCalls = new ToolCallAccumulator();
      let logprobSum = 0;
      let logprobCount = 0;
      let firstTokenOptions: { token: string; logprob: number }[] | undefined;
      let finishReason: string | undefined;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;
      let tokensPerSecond: number | undefined;
      let prefillTokensPerSecond: number | undefined;
      let promptEvalMs: number | undefined;
      let evalMs: number | undefined;
      let cachedPromptTokens: number | undefined;

      for await (const data of readSseData(res.body, signal)) {
        if (data === "[DONE]") break;
        const parsed = StreamChunk.safeParse(parseJsonLine(data, spec.label));
        if (!parsed.success) throw new AppError("engine_error", `${spec.label} sent an unexpected chunk`, { cause: parsed.error });
        const chunk = parsed.data;
        for (const choice of chunk.choices ?? []) {
          for (const lp of choice.logprobs?.content ?? []) {
            logprobSum += lp.logprob;
            logprobCount++;
            if (logprobCount === 1 && lp.top_logprobs?.length) firstTokenOptions = lp.top_logprobs.map((t) => ({ token: t.token, logprob: t.logprob }));
          }
          if (choice.delta?.reasoning_content) yield { type: "thinking", delta: choice.delta.reasoning_content };
          if (choice.delta?.content) yield { type: "text", delta: choice.delta.content };
          for (const fragment of choice.delta?.tool_calls ?? []) {
            toolCalls.add({
              index: fragment.index,
              id: fragment.id ?? undefined,
              name: fragment.function?.name ?? undefined,
              arguments: fragment.function?.arguments ?? undefined,
            });
          }
          if (choice.finish_reason) finishReason = choice.finish_reason;
        }
        if (chunk.usage) {
          promptTokens = chunk.usage.prompt_tokens ?? promptTokens;
          completionTokens = chunk.usage.completion_tokens ?? completionTokens;
        }
        if (chunk.timings?.predicted_per_second !== undefined) tokensPerSecond = chunk.timings.predicted_per_second;
        if (chunk.timings?.prompt_per_second !== undefined) prefillTokensPerSecond = chunk.timings.prompt_per_second;
        if (chunk.timings?.prompt_ms !== undefined) promptEvalMs = chunk.timings.prompt_ms;
        if (chunk.timings?.predicted_ms !== undefined) evalMs = chunk.timings.predicted_ms;
        if (chunk.timings?.cache_n !== undefined) cachedPromptTokens = chunk.timings.cache_n;
      }

      for (const assembled of toolCalls.finish()) {
        yield assembled.ok ? { type: "toolCall", call: assembled.call } : { type: "toolCallInvalid", ...assembled.invalid };
      }
      yield {
        type: "usage",
        usage: {
          ...(promptTokens !== undefined ? { promptTokens } : {}),
          ...(completionTokens !== undefined ? { completionTokens } : {}),
          ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
          ...(prefillTokensPerSecond !== undefined ? { prefillTokensPerSecond } : {}),
          ...(promptEvalMs !== undefined ? { promptEvalMs } : {}),
          ...(evalMs !== undefined ? { evalMs } : {}),
          ...(cachedPromptTokens !== undefined ? { cachedPromptTokens } : {}),
          ...(firstTokenOptions ? { firstTokenOptions } : {}),
          ...(logprobCount > 0 ? { meanLogprob: logprobSum / logprobCount } : {}),
        },
      };
      yield {
        type: "done",
        reason: finishReason === "tool_calls" ? "tool_calls" : finishReason === "length" ? "length" : "stop",
      };
    },

    async embed(model, inputs, signal) {
      const res = await fetchWithTimeout(
        `${baseUrl}/v1/embeddings`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, input: inputs }) },
        { timeoutMs: REQUEST_TIMEOUT_MS * 2, signal },
      );
      if (!res.ok) throw new AppError("engine_error", `${spec.label} /v1/embeddings: ${await readErrorBody(res)}`);
      const parsed = EmbeddingsRes.safeParse(await res.json());
      if (!parsed.success) throw new AppError("engine_error", `${spec.label} /v1/embeddings returned an unexpected shape`, { cause: parsed.error });
      return [...parsed.data.data]
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        .map((item) => item.embedding);
    },

    async rerank(model, query, documents, signal) {
      const res = await fetchWithTimeout(
        `${baseUrl}/v1/rerank`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, query, documents }) },
        { timeoutMs: REQUEST_TIMEOUT_MS * 2, signal },
      );
      if (!res.ok) throw new AppError("engine_error", `${spec.label} /v1/rerank: ${await readErrorBody(res)}`);
      const parsed = RerankRes.safeParse(await res.json());
      if (!parsed.success) throw new AppError("engine_error", `${spec.label} /v1/rerank returned an unexpected shape`, { cause: parsed.error });
      const results = Array.isArray(parsed.data)
        ? parsed.data
        : parsed.data.results.map((r) => ({ index: r.index, score: r.relevance_score }));
      if (results.some((r) => r.index >= documents.length)) throw new AppError("engine_error", `${spec.label} /v1/rerank returned an out-of-range index`);
      return [...results].sort((a, b) => b.score - a.score).map((r) => ({ index: r.index, score: r.score }));
    },
  };
}
