import { afterEach, describe, expect, it } from "vitest";
import type { ChatEvent } from "@co/core";
import { providerFactories } from "../src/registry.ts";
import { buildOpenAiChatBody } from "../src/openai-compat.ts";
import { startFakeServer } from "./fake-server.ts";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const sse = (o: unknown) => `data: ${typeof o === "string" ? o : JSON.stringify(o)}\n\n`;

describe("openai-compatible adapter", () => {
  it("assembles fragmented tool-call deltas and reasoning, then reports usage", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sse({ choices: [{ delta: { reasoning_content: "think" } }] }));
      res.write(sse({ choices: [{ delta: { content: "ok" } }] }));
      res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "shell", arguments: '{"argv":' } }] } }] }));
      res.write(sse({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '["ls"]}' } }] }, finish_reason: "tool_calls" }] }));
      res.write(sse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 7 }, timings: { predicted_per_second: 55.5 } }));
      res.end(sse("[DONE]"));
    });
    close = srv.close;
    const provider = providerFactories.llamacpp({ baseUrl: srv.url });
    const events: ChatEvent[] = [];
    for await (const ev of provider.chat({ model: "m", messages: [{ role: "user", content: "x" }] }, new AbortController().signal)) events.push(ev);
    expect(events).toEqual([
      { type: "thinking", delta: "think" },
      { type: "text", delta: "ok" },
      { type: "toolCall", call: { id: "c1", name: "shell", arguments: { argv: ["ls"] } } },
      { type: "usage", usage: { promptTokens: 5, completionTokens: 7, tokensPerSecond: 55.5 } },
      { type: "done", reason: "tool_calls" },
    ]);
  });

  it("maps llama.cpp timings (prompt_ms, predicted_ms, cache_n) to prefill/decode time and cached prompt tokens", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sse({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] }));
      res.write(
        sse({
          choices: [],
          usage: { prompt_tokens: 237, completion_tokens: 35 },
          timings: { cache_n: 236, prompt_n: 1, prompt_ms: 30.958, prompt_per_second: 32.3, predicted_n: 35, predicted_ms: 661.064, predicted_per_second: 52.9 },
        }),
      );
      res.end(sse("[DONE]"));
    });
    close = srv.close;
    const provider = providerFactories.llamacpp({ baseUrl: srv.url });
    const events: ChatEvent[] = [];
    for await (const ev of provider.chat({ model: "m", messages: [{ role: "user", content: "x" }] }, new AbortController().signal)) events.push(ev);
    expect(events.find((e) => e.type === "usage")).toMatchObject({
      usage: { promptTokens: 237, completionTokens: 35, promptEvalMs: 30.958, evalMs: 661.064, cachedPromptTokens: 236 },
    });
  });

  it("maps structured output to response_format json_schema and tool results to tool_call_id", () => {
    const body = buildOpenAiChatBody({
      model: "m",
      format: { type: "object" },
      messages: [
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "fs.read", arguments: { path: "a" } }] },
        { role: "tool", content: "file text", toolCallId: "c1" },
      ],
    });
    expect(body).toMatchObject({
      response_format: { type: "json_schema", json_schema: { schema: { type: "object" } } },
      messages: [
        { role: "assistant", tool_calls: [{ id: "c1", function: { name: "fs.read", arguments: '{"path":"a"}' } }] },
        { role: "tool", content: "file text", tool_call_id: "c1" },
      ],
    });
  });

  it("lists models from /v1/models", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: [{ id: "qwen3-8b", object: "model" }] }));
    });
    close = srv.close;
    const provider = providerFactories.lmstudio({ baseUrl: srv.url });
    await expect(provider.listModels(new AbortController().signal)).resolves.toEqual([{ id: "qwen3-8b" }]);
    await expect(provider.detect(new AbortController().signal)).resolves.toEqual({ reachable: true, warnings: [] });
  });
});

describe("images for vision models", () => {
  it("sends the text and each image as typed content parts, with the right data-URL type", () => {
    const body = buildOpenAiChatBody({
      model: "qwen3-vl",
      messages: [
        { role: "user", content: "Transcribe this.", images: ["iVBORw0KGgoAAAA", "/9j/4AAQSkZJRg"] },
        { role: "user", content: "No image here." },
      ],
    });
    expect(body["messages"]).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Transcribe this." },
          { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgoAAAA" } },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQSkZJRg" } },
        ],
      },
      { role: "user", content: "No image here." },
    ]);
  });
});

describe("replies and vectors", () => {
  it("says when a reply was cut at the token limit", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(sse({ choices: [{ delta: { content: "half" }, finish_reason: "length" }] }));
      res.end(sse("[DONE]"));
    });
    close = srv.close;
    const events: ChatEvent[] = [];
    for await (const ev of providerFactories.llamacpp({ baseUrl: srv.url }).chat({ model: "m", messages: [{ role: "user", content: "x" }] }, new AbortController().signal)) events.push(ev);
    expect(events.at(-1)).toEqual({ type: "done", reason: "length" });
  });

  it("gives each text its own vector when the server answers out of order", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] }));
    });
    close = srv.close;
    await expect(providerFactories.llamacpp({ baseUrl: srv.url }).embed!("m", ["a", "b"], new AbortController().signal)).resolves.toEqual([[1], [2]]);
  });
});
