import { afterEach, describe, expect, it } from "vitest";
import type { ChatEvent } from "@co/core";
import { createOllamaProvider } from "../src/ollama.ts";
import { refusingServer, startFakeServer } from "./fake-server.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function collect(it: AsyncIterable<ChatEvent>): Promise<ChatEvent[]> {
  const out: ChatEvent[] = [];
  for await (const ev of it) out.push(ev);
  return out;
}

describe("ollama adapter", () => {
  it("streams thinking, text, tool calls and usage from NDJSON, and sends num_ctx/think/format", async () => {
    const lines = [
      { message: { thinking: "hmm" } },
      { message: { content: "Hel" } },
      { message: { content: "lo" } },
      { message: { tool_calls: [{ function: { name: "fs.read", arguments: { path: "a.ts" } } }] } },
      { done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 20, eval_duration: 500_000_000, load_duration: 4_200_000_000 },
    ];
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      for (const l of lines) res.write(JSON.stringify(l) + "\n");
      res.end();
    });
    close = srv.close;
    const provider = createOllamaProvider({ baseUrl: srv.url });
    const events = await collect(
      provider.chat({ model: "m", messages: [{ role: "user", content: "hi" }], numCtx: 32768, think: true, format: { type: "object" } }, new AbortController().signal),
    );
    expect(events).toEqual([
      { type: "thinking", delta: "hmm" },
      { type: "text", delta: "Hel" },
      { type: "text", delta: "lo" },
      { type: "toolCall", call: { id: "call_0", name: "fs.read", arguments: { path: "a.ts" } } },
      { type: "usage", usage: { promptTokens: 10, completionTokens: 20, tokensPerSecond: 40, loadDurationMs: 4200, evalMs: 500 } },
      { type: "done", reason: "tool_calls" },
    ]);
    const sent = JSON.parse(srv.requests[0]?.body ?? "{}") as Record<string, unknown>;
    expect(sent).toMatchObject({ model: "m", stream: true, think: true, format: { type: "object" }, options: { num_ctx: 32768 } });
    expect(sent).not.toHaveProperty("options.min_p");
  });

  it("maps prompt_eval_duration and eval_duration (nanoseconds) to promptEvalMs and evalMs", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write(JSON.stringify({ message: { content: "ok" } }) + "\n");
      res.end(JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 300, prompt_eval_duration: 150_000_000, eval_count: 40, eval_duration: 800_000_000, load_duration: 0 }) + "\n");
    });
    close = srv.close;
    const events = await collect(createOllamaProvider({ baseUrl: srv.url }).chat({ model: "m", messages: [{ role: "user", content: "hi" }] }, new AbortController().signal));
    const usage = events.find((e) => e.type === "usage");
    expect(usage).toMatchObject({ usage: { promptTokens: 300, promptEvalMs: 150, evalMs: 800, prefillTokensPerSecond: 2000, tokensPerSecond: 50, loadDurationMs: 0 } });
  });

  it("surfaces an error line as an engine_error", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200);
      res.end(JSON.stringify({ error: "model 'x' not found" }) + "\n");
    });
    close = srv.close;
    const provider = createOllamaProvider({ baseUrl: srv.url });
    await expect(collect(provider.chat({ model: "x", messages: [] }, new AbortController().signal))).rejects.toMatchObject({
      code: "engine_error",
      message: expect.stringContaining("not found"),
    });
  });

  it("reports cancellation as aborted when the caller aborts mid-stream", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200);
      res.write(JSON.stringify({ message: { content: "a" } }) + "\n");
      // never ends: only the client abort can stop this
    });
    close = srv.close;
    const provider = createOllamaProvider({ baseUrl: srv.url });
    const ac = new AbortController();
    const run = (async () => {
      for await (const ev of provider.chat({ model: "m", messages: [] }, ac.signal)) {
        if (ev.type === "text") ac.abort();
      }
    })();
    await expect(run).rejects.toMatchObject({ code: "aborted" });
  });

  it("detects an unreachable server as not reachable instead of throwing", async () => {
    const dead = await refusingServer();
    close = dead.close;
    const provider = createOllamaProvider({ baseUrl: dead.url });
    await expect(provider.detect(new AbortController().signal)).resolves.toEqual({ reachable: false, warnings: [] });
  });
});


describe("images for vision models", () => {
  it("passes base64 images on the message as Ollama expects", async () => {
    const { buildOllamaChatBody } = await import("../src/ollama.ts");
    const body = buildOllamaChatBody({ model: "qwen3-vl:8b", messages: [{ role: "user", content: "Read it.", images: ["iVBORw0KGgo"] }] });
    expect(body["messages"]).toEqual([{ role: "user", content: "Read it.", images: ["iVBORw0KGgo"] }]);
  });
});

describe("cached prompts, seeds and one-token answers", () => {
  async function usageOf(done: Record<string, unknown>, first: Record<string, unknown> = { message: { content: "yes" } }) {
    const srv = await startFakeServer((_req, _body, res) => void res.end(`${JSON.stringify(first)}\n${JSON.stringify({ done: true, eval_count: 1, ...done })}\n`));
    close = srv.close;
    const events = await collect(
      createOllamaProvider({ baseUrl: srv.url }).chat({ model: "m", messages: [{ role: "user", content: "hi" }], logprobs: true, topLogprobs: 5, seed: 7 }, new AbortController().signal),
    );
    const usage = events.find((e) => e.type === "usage");
    return { usage: usage?.type === "usage" ? usage.usage : {}, sent: JSON.parse(srv.requests[0]!.body) as Record<string, unknown> };
  }

  it("reports cached prompt tokens and measures reading speed on the fresh ones only", async () => {
    const { usage } = await usageOf({ prompt_eval_count: 20_000, prompt_eval_cached_count: 19_000, prompt_eval_duration: 2_000_000_000 });
    expect(usage).toMatchObject({ promptTokens: 20_000, cachedPromptTokens: 19_000, prefillTokensPerSecond: 500 });
    await close?.();
    // A handful of fresh tokens says nothing about speed, so no figure is given.
    expect((await usageOf({ prompt_eval_count: 20_000, prompt_eval_cached_count: 19_990, prompt_eval_duration: 50_000_000 })).usage).not.toHaveProperty("prefillTokensPerSecond");
  });

  it("sends the seed and asks for alternatives, and returns those of the first token", async () => {
    const top = [{ token: "yes", logprob: -0.1 }, { token: "no", logprob: -2.4 }];
    const { usage, sent } = await usageOf({}, { message: { content: "yes" }, logprobs: [{ token: "yes", logprob: -0.1, top_logprobs: top }, { token: "x", logprob: -1, top_logprobs: [{ token: "z", logprob: 0 }] }] });
    expect(sent).toMatchObject({ logprobs: true, top_logprobs: 5, options: { seed: 7 } });
    expect(usage).toMatchObject({ firstTokenOptions: top });
  });
});
