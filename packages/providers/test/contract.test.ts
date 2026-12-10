import type { ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { ChatEvent, ProviderId } from "@co/core";
import { providerFactories } from "../src/registry.ts";
import { refusingServer, startFakeServer } from "./fake-server.ts";

/**
 * One behavioural contract every engine adapter must meet, run against each registry entry over real HTTP.
 * The fixtures map is keyed by ProviderId, so adding a provider to the registry fails typecheck until it gets
 * a wire-format fixture here and passes the same suite.
 */
interface Dialect {
  /** Starts a successful stream with one text delta (left open). */
  readonly firstText: (res: ServerResponse) => void;
  /** Finishes a stream with usage (2 prompt / 3 completion tokens). */
  readonly finishWithUsage: (res: ServerResponse) => void;
  /** Answers a chat request with an engine-side error ("model not found"). */
  readonly error: (res: ServerResponse) => void;
}

const sse = (o: unknown) => `data: ${typeof o === "string" ? o : JSON.stringify(o)}\n\n`;
const ndjson = (o: unknown) => `${JSON.stringify(o)}\n`;

const OLLAMA: Dialect = {
  firstText: (res) => {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(ndjson({ message: { content: "a" } }));
  },
  finishWithUsage: (res) => res.end(ndjson({ done: true, done_reason: "stop", prompt_eval_count: 2, eval_count: 3 })),
  error: (res) => {
    res.writeHead(200);
    res.end(ndjson({ error: "model 'x' not found" }));
  },
};

const OPENAI_COMPAT: Dialect = {
  firstText: (res) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(sse({ choices: [{ delta: { content: "a" } }] }));
  },
  finishWithUsage: (res) => {
    res.write(sse({ choices: [{ delta: {}, finish_reason: "stop" }] }));
    res.write(sse({ choices: [], usage: { prompt_tokens: 2, completion_tokens: 3 } }));
    res.end(sse("[DONE]"));
  },
  error: (res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "model 'x' not found" } }));
  },
};

const FIXTURES = {
  ollama: OLLAMA,
  llamacpp: OPENAI_COMPAT,
  lmstudio: OPENAI_COMPAT,
  openaiCompat: OPENAI_COMPAT,
} as const satisfies Record<ProviderId, Dialect>;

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

describe.each(Object.keys(providerFactories) as ProviderId[])("provider contract: %s", (id) => {
  const dialect = FIXTURES[id];
  const request = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };

  it("reports an unreachable engine as not reachable instead of throwing", async () => {
    const dead = await refusingServer();
    close = dead.close;
    const provider = providerFactories[id]({ baseUrl: dead.url });
    await expect(provider.detect(new AbortController().signal)).resolves.toMatchObject({ reachable: false });
  });

  it("streams text and ends with usage then done", async () => {
    const srv = await startFakeServer((_req, _body, res) => {
      dialect.firstText(res);
      dialect.finishWithUsage(res);
    });
    close = srv.close;
    const events = await collect(providerFactories[id]({ baseUrl: srv.url }).chat(request, new AbortController().signal));
    expect(events[0]).toEqual({ type: "text", delta: "a" });
    expect(events.find((e) => e.type === "usage")).toMatchObject({ usage: { promptTokens: 2, completionTokens: 3 } });
    expect(events.at(-1)?.type).toBe("done");
  });

  it("turns an engine error into an engine_error carrying the engine's message", async () => {
    const srv = await startFakeServer((_req, _body, res) => dialect.error(res));
    close = srv.close;
    await expect(collect(providerFactories[id]({ baseUrl: srv.url }).chat(request, new AbortController().signal))).rejects.toMatchObject({
      code: "engine_error",
      message: expect.stringContaining("not found"),
    });
  });

  it("reports a caller abort mid-stream as aborted", async () => {
    const srv = await startFakeServer((_req, _body, res) => dialect.firstText(res)); // never finishes
    close = srv.close;
    const ac = new AbortController();
    const run = (async () => {
      for await (const ev of providerFactories[id]({ baseUrl: srv.url }).chat(request, ac.signal)) {
        if (ev.type === "text") ac.abort();
      }
    })();
    await expect(run).rejects.toMatchObject({ code: "aborted" });
  });
});
