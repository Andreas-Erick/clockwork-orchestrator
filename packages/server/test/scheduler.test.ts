import { describe, expect, it } from "vitest";
import { EngineScheduler } from "../src/scheduler.ts";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe("EngineScheduler", () => {
  it("runs one job per backend at a time, in FIFO order, and reports queue positions", async () => {
    const s = new EngineScheduler(1);
    const order: string[] = [];
    const gate = deferred();
    const positions: number[] = [];
    const a = s.enqueue("ollama", "m", async () => { order.push("a:start"); await gate.promise; order.push("a:end"); }, { signal: new AbortController().signal });
    const b = s.enqueue("ollama", "m", async () => { order.push("b"); }, { signal: new AbortController().signal, onPosition: (p) => positions.push(p) });
    const other = s.enqueue("lmstudio", "m", async () => { order.push("other"); }, { signal: new AbortController().signal });
    await other;
    expect(s.snapshot().depth).toBe(1);
    gate.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(["a:start", "other", "a:end", "b"]);
    expect(positions[0]).toBe(1);
    expect(s.snapshot()).toEqual({ depth: 0, active: null });
  });

  it("removes a job aborted while queued without running it", async () => {
    const s = new EngineScheduler(1);
    const gate = deferred();
    const first = s.enqueue("ollama", "m", () => gate.promise, { signal: new AbortController().signal });
    const ac = new AbortController();
    let ran = false;
    const second = s.enqueue("ollama", "m", async () => { ran = true; }, { signal: ac.signal });
    ac.abort();
    await expect(second).rejects.toMatchObject({ code: "aborted" });
    gate.resolve();
    await first;
    expect(ran).toBe(false);
  });

  it("keeps going after a job throws, even when 20 jobs are queued in one tick", async () => {
    const s = new EngineScheduler(1);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => s.enqueue("ollama", "m", async () => { if (i % 3 === 0) throw new Error(`fail ${i}`); return i; }, { signal: new AbortController().signal })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(13);
    expect(s.snapshot().depth).toBe(0);
  });
});
