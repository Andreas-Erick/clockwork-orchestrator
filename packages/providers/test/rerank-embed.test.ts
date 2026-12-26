import { afterEach, describe, expect, it } from "vitest";
import { createOllamaProvider } from "../src/ollama.ts";
import { createProviders, providerFactories } from "../src/registry.ts";
import { startFakeOllama, startFakeServer } from "./fake-server.ts";

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});
const signal = new AbortController().signal;

describe("llama.cpp /v1/rerank", () => {
  it("sends query + documents and returns scores sorted best-first from the Jina response shape", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.end(JSON.stringify({ model: "qwen3-reranker", object: "list", results: [{ index: 0, relevance_score: 0.2 }, { index: 2, relevance_score: 0.9 }, { index: 1, relevance_score: 0.05 }] }));
    });
    closers.push(srv.close);
    const provider = providerFactories.llamacpp({ baseUrl: srv.url });
    expect(provider.capabilities("qwen3-reranker").rerank).toBe(true);
    const out = await provider.rerank!("qwen3-reranker", "where is the timeout?", ["a", "b", "c"], signal);
    expect(out).toEqual([
      { index: 2, score: 0.9 },
      { index: 0, score: 0.2 },
      { index: 1, score: 0.05 },
    ]);
    expect(srv.requests[0]?.url).toBe("/v1/rerank");
    expect(JSON.parse(srv.requests[0]!.body)).toEqual({ model: "qwen3-reranker", query: "where is the timeout?", documents: ["a", "b", "c"] });
  });

  it("accepts the bare TEI array shape too", async () => {
    const srv = await startFakeServer((_req, _body, res) => void res.end(JSON.stringify([{ index: 1, score: 0.7 }, { index: 0, score: 0.3 }])));
    closers.push(srv.close);
    const out = await providerFactories.llamacpp({ baseUrl: srv.url }).rerank!("r", "q", ["a", "b"], signal);
    expect(out).toEqual([
      { index: 1, score: 0.7 },
      { index: 0, score: 0.3 },
    ]);
  });

  it("rejects an HTTP error, a malformed body and an out-of-range index as engine errors", async () => {
    let reply: { status: number; body: unknown } = { status: 500, body: { error: "reranking disabled" } };
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(reply.status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply.body));
    });
    closers.push(srv.close);
    const provider = providerFactories.llamacpp({ baseUrl: srv.url });
    await expect(provider.rerank!("r", "q", ["a"], signal)).rejects.toMatchObject({ code: "engine_error" });
    reply = { status: 200, body: { results: [{ index: 0 }] } };
    await expect(provider.rerank!("r", "q", ["a"], signal)).rejects.toThrow(/unexpected shape/);
    reply = { status: 200, body: { results: [{ index: 3, relevance_score: 0.5 }] } };
    await expect(provider.rerank!("r", "q", ["a"], signal)).rejects.toThrow(/out-of-range/);
  });

  it("is advertised only for llama.cpp, where --reranking serves it", () => {
    expect(providerFactories.lmstudio({}).capabilities("m").rerank).not.toBe(true);
    expect(providerFactories.openaiCompat({}).capabilities("m").rerank).not.toBe(true);
    expect(createOllamaProvider({}).rerank).toBeUndefined();
  });
});

describe("ollama /api/embed dimensions", () => {
  async function embedBody(config: { embedDimensions?: number } | Readonly<Record<string, string>>, viaEnv = false) {
    const srv = await startFakeOllama((_req, _body, res) => void res.end(JSON.stringify({ embeddings: [[0.1, 0.2]] })));
    closers.push(srv.close);
    const provider = viaEnv
      ? createProviders({ ...(config as Record<string, string>), CO_OLLAMA_URL: srv.url }).get("ollama")!
      : createOllamaProvider({ baseUrl: srv.url, ...(config as { embedDimensions?: number }) });
    await provider.embed!("embeddinggemma", ["hello"], signal);
    return JSON.parse(srv.requests[0]!.body) as Record<string, unknown>;
  }

  it("sends dimensions only when configured", async () => {
    expect(await embedBody({ embedDimensions: 256 })).toMatchObject({ model: "embeddinggemma", input: ["hello"], dimensions: 256 });
    expect(await embedBody({})).not.toHaveProperty("dimensions");
  });

  it("asks for a small context and the chat model's stay, so the search model fits beside it", async () => {
    // Without these Ollama reserves its default context (32K on a 24 GB card) and unloads after 5 minutes.
    expect(await embedBody({})).toEqual({ model: "embeddinggemma", input: ["hello"], options: { num_ctx: 4_096 }, keep_alive: "15m" });
  });

  it("reads CO_OLLAMA_EMBED_DIMENSIONS and ignores invalid values", async () => {
    expect((await embedBody({ CO_OLLAMA_EMBED_DIMENSIONS: "128" }, true))["dimensions"]).toBe(128);
    expect(await embedBody({ CO_OLLAMA_EMBED_DIMENSIONS: "abc" }, true)).not.toHaveProperty("dimensions");
    expect(await embedBody({ CO_OLLAMA_EMBED_DIMENSIONS: "-4" }, true)).not.toHaveProperty("dimensions");
  });
});
