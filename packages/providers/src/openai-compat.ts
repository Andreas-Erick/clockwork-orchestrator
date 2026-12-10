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
      }),
    )
    .optional(),
  usage: z.looseObject({ prompt_tokens: z.number().optional(), completion_tokens: z.number().optional() }).nullish(),
  timings: z.looseObject({ predicted_per_second: z.number().optional(), prompt_per_second: z.number().optional() }).optional(),
});

export interface OpenAiCompatSpec {
  readonly id: ProviderId;
  readonly label: string;
  readonly defaultBaseUrl: string;
  readonly capabilities: Capabilities;
}

function toOpenAiMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === "tool") {
    return { role: "tool", content: message.content, tool_call_id: message.toolCallId ?? "" };
  }
  return {
    role: message.role,
    content: message.content,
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
      let finishReason: string | undefined;
      let promptTokens: number | undefined;
      let completionTokens: number | undefined;
      let tokensPerSecond: number | undefined;
      let prefillTokensPerSecond: number | undefined;

      for await (const data of readSseData(res.body, signal)) {
        if (data === "[DONE]") break;
        const parsed = StreamChunk.safeParse(parseJsonLine(data, spec.label));
        if (!parsed.success) throw new AppError("engine_error", `${spec.label} sent an unexpected chunk`, { cause: parsed.error });
        const chunk = parsed.data;
        for (const choice of chunk.choices ?? []) {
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
      }

      for (const call of toolCalls.finish()) yield { type: "toolCall", call };
      yield {
        type: "usage",
        usage: {
          ...(promptTokens !== undefined ? { promptTokens } : {}),
          ...(completionTokens !== undefined ? { completionTokens } : {}),
          ...(tokensPerSecond !== undefined ? { tokensPerSecond } : {}),
          ...(prefillTokensPerSecond !== undefined ? { prefillTokensPerSecond } : {}),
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
  };
}
