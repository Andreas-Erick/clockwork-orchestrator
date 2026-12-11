import type { Capabilities, ModelProvider, ProviderFactory, ProviderId } from "@co/core";
import { createOllamaProvider } from "./ollama.ts";
import { createOpenAiCompatProvider } from "./openai-compat.ts";

const OPENAI_COMPAT_CAPS: Capabilities = {
  tools: true,
  thinking: true,
  structuredOutput: "json_schema",
  ctxControl: false,
  loadUnload: false,
  vramIntrospection: false,
  streamingToolDeltas: "fragments",
  minP: true,
  pull: false,
  thinkLevels: true,
  embeddings: true,
  samplers: true,
  // vLLM compiles schemas with xgrammar (or guidance); llama.cpp overrides this below.
  grammarDialect: "xgrammar",
};
// LM Studio's OpenAI endpoint does not document min_p, so it is not sent there.
const LMSTUDIO_CAPS: Capabilities = { ...OPENAI_COMPAT_CAPS, minP: false };
// llama-server serves /v1/rerank when started with --reranking (the "Reranker" launch preset).
const LLAMACPP_CAPS: Capabilities = { ...OPENAI_COMPAT_CAPS, rerank: true, grammarDialect: "llamacpp-gbnf" };

/**
 * Typed registry: adding a backend means adding one entry here.
 * Default ports: llama.cpp 8080 (older builds; newer docs mention 9931, see research 4.8),
 * LM Studio 1234, vLLM 8000. Override with CO_<ID>_URL.
 */
export const providerFactories = {
  ollama: createOllamaProvider,
  llamacpp: (config) =>
    createOpenAiCompatProvider({ id: "llamacpp", label: "llama.cpp server", defaultBaseUrl: "http://127.0.0.1:8080", capabilities: LLAMACPP_CAPS }, config),
  lmstudio: (config) =>
    createOpenAiCompatProvider({ id: "lmstudio", label: "LM Studio", defaultBaseUrl: "http://127.0.0.1:1234", capabilities: LMSTUDIO_CAPS }, config),
  openaiCompat: (config) =>
    createOpenAiCompatProvider(
      { id: "openaiCompat", label: "OpenAI-compatible (vLLM)", defaultBaseUrl: "http://127.0.0.1:8000", capabilities: OPENAI_COMPAT_CAPS },
      config,
    ),
} as const satisfies Record<ProviderId, ProviderFactory>;

const ENV_URL_KEYS = {
  ollama: "CO_OLLAMA_URL",
  llamacpp: "CO_LLAMACPP_URL",
  lmstudio: "CO_LMSTUDIO_URL",
  openaiCompat: "CO_OPENAI_COMPAT_URL",
} as const satisfies Record<ProviderId, string>;

/** CO_OLLAMA_EMBED_DIMENSIONS: shorter Matryoshka embeddings (e.g. 256). Re-index the workspace after changing it. */
function embedDimensions(env: Readonly<Record<string, string | undefined>>): { embedDimensions?: number } {
  const n = Number(env["CO_OLLAMA_EMBED_DIMENSIONS"]);
  return Number.isInteger(n) && n > 0 ? { embedDimensions: n } : {};
}

export function createProviders(env: Readonly<Record<string, string | undefined>>): ReadonlyMap<ProviderId, ModelProvider> {
  const entries = (Object.keys(providerFactories) as ProviderId[]).map((id) => {
    const baseUrl = env[ENV_URL_KEYS[id]];
    return [id, providerFactories[id]({ ...(baseUrl ? { baseUrl } : {}), ...(id === "ollama" ? embedDimensions(env) : {}) })] as const;
  });
  return new Map(entries);
}
