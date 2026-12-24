import { describe, expect, it } from "vitest";
import { startFakeServer } from "./fake-server.ts";
import { MAX_LINE_BYTES, fetchWithTimeout, readLines } from "../src/http.ts";
import { readTextCapped } from "../src/index.ts";

function streamOf(chunks: number, chunkBytes: number): ReadableStream<Uint8Array> {
  let sent = 0;
  const chunk = new Uint8Array(chunkBytes).fill(0x61);
  return new ReadableStream({
    pull(controller) {
      if (sent++ >= chunks) controller.close();
      else controller.enqueue(chunk);
    },
  });
}

describe("bounded reads from engines and MCP servers ([SEC-08])", () => {
  it("gives up on a line that never ends instead of buffering it forever", async () => {
    const lines = readLines(streamOf(Math.ceil(MAX_LINE_BYTES / 65_536) + 2, 65_536), new AbortController().signal);
    await expect(lines.next()).rejects.toMatchObject({ code: "engine_error" });
  });

  it("caps a buffered response body", async () => {
    const res = new Response(streamOf(40, 65_536));
    const { text, truncated } = await readTextCapped(res, 1_000_000);
    expect(truncated).toBe(true);
    expect(text.length).toBeLessThanOrEqual(1_000_000);
  });
});

describe("stalled engine streams", () => {
  it("fails with a timeout instead of ending cleanly when the engine goes silent", async () => {
    const silent = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("first\n")); // then nothing, and never closes
      },
    });
    const lines = readLines(silent, new AbortController().signal, 50);
    expect((await lines.next()).value).toBe("first");
    await expect(lines.next()).rejects.toMatchObject({ code: "timeout" });
  });

  it("re-arms the idle timer on every chunk, so a slow but steady stream completes", async () => {
    let n = 0;
    const steady = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await new Promise((r) => setTimeout(r, 20));
        if (n++ < 6) controller.enqueue(new TextEncoder().encode(`line ${n}\n`));
        else controller.close();
      },
    });
    const got: string[] = [];
    for await (const line of readLines(steady, new AbortController().signal, 80)) got.push(line);
    expect(got).toEqual(["line 1", "line 2", "line 3", "line 4", "line 5", "line 6"]); // 120 ms total, never 80 ms idle
  });
});

it("a stream may go on for longer than the wait for its first byte", async () => {
  const srv = await startFakeServer((_req, _body, res) => {
    res.writeHead(200);
    res.write("a");
    setTimeout(() => res.end("b"), 400);
  });
  try {
    const res = await fetchWithTimeout(srv.url, {}, { timeoutMs: 200, signal: new AbortController().signal, scope: "headers" });
    expect(await res.text()).toBe("ab");
  } finally {
    await srv.close();
  }
});
