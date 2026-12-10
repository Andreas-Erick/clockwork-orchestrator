import { describe, expect, it } from "vitest";
import { MAX_LINE_BYTES, readLines } from "../src/http.ts";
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
