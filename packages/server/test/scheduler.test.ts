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

  it("tells each job how long it waited for its backend: ~0 when free, at least the blocker's run time when queued", async () => {
    const s = new EngineScheduler(1);
    const gate = deferred();
    let firstWait = -1;
    let secondWait = -1;
    let otherWait = -1;
    const first = s.enqueue("ollama", "m", async ({ queueMs }) => { firstWait = queueMs; await gate.promise; }, { signal: new AbortController().signal });
    const second = s.enqueue("ollama", "m", async ({ queueMs }) => { secondWait = queueMs; }, { signal: new AbortController().signal });
    await s.enqueue("lmstudio", "m", async ({ queueMs }) => { otherWait = queueMs; }, { signal: new AbortController().signal });
    const heldFor = 60;
    await new Promise((r) => setTimeout(r, heldFor));
    gate.resolve();
    await Promise.all([first, second]);
    expect(firstWait).toBeGreaterThanOrEqual(0);
    expect(firstWait).toBeLessThan(heldFor / 2);
    expect(otherWait).toBeLessThan(heldFor / 2);
    // Timers may fire a millisecond early on Windows; the wait must still cover the blocker's hold.
    expect(secondWait).toBeGreaterThanOrEqual(heldFor - 5);
  });

  it("with 2 slots, overlaps two same-model jobs, queues a third, and makes a different model wait for the engine to drain", async () => {
    const s = new EngineScheduler(1);
    s.setConcurrency("llamacpp", 2);
    expect(s.concurrency("llamacpp")).toBe(2);
    expect(s.concurrency("ollama")).toBe(1);
    const gates = [deferred(), deferred(), deferred()];
    const log: string[] = [];
    const sig = () => new AbortController().signal;
    const job = (name: string, gate?: { promise: Promise<void> }) => async () => { log.push(`${name}:start`); await gate?.promise; log.push(`${name}:end`); };
    const a = s.enqueue("llamacpp", "m1", job("a", gates[0]), { signal: sig() });
    const b = s.enqueue("llamacpp", "m1", job("b", gates[1]), { signal: sig() });
    const other = s.enqueue("llamacpp", "m2", job("other"), { signal: sig() });
    const c = s.enqueue("llamacpp", "m1", job("c", gates[2]), { signal: sig() });
    await Promise.resolve();
    expect(log).toEqual(["a:start", "b:start"]);
    expect(s.snapshot().depth).toBe(2);
    gates[0]?.resolve();
    await a;
    await new Promise((r) => setTimeout(r, 5));
    // A slot is free, but the head of the queue is a different model: it waits for b to finish too (FIFO, no swap mid-run).
    expect(log).toEqual(["a:start", "b:start", "a:end"]);
    gates[1]?.resolve();
    await other;
    await new Promise((r) => setTimeout(r, 5));
    expect(log.slice(3)).toEqual(["b:end", "other:start", "other:end", "c:start"]);
    gates[2]?.resolve();
    await Promise.all([b, c]);
    expect(s.snapshot()).toEqual({ depth: 0, active: null });
  });

  it("clamps the slot count to 1..8", () => {
    const s = new EngineScheduler();
    s.setConcurrency("ollama", 0);
    expect(s.concurrency("ollama")).toBe(1);
    s.setConcurrency("ollama", 99);
    expect(s.concurrency("ollama")).toBe(8);
    s.setConcurrency("ollama", Number.NaN);
    expect(s.concurrency("ollama")).toBe(1);
  });

  it("still measures queue wait when slots are shared: the overflow job waits for a running one", async () => {
    const s = new EngineScheduler(1);
    s.setConcurrency("ollama", 2);
    const gate = deferred();
    const waits: number[] = [];
    const run = () => s.enqueue("ollama", "m", async ({ queueMs }) => { waits.push(queueMs); await gate.promise; }, { signal: new AbortController().signal });
    const jobs = [run(), run(), run()];
    await new Promise((r) => setTimeout(r, 50));
    gate.resolve();
    await Promise.all(jobs);
    expect(waits).toHaveLength(3);
    expect(Math.max(waits[0] ?? 99, waits[1] ?? 99)).toBeLessThan(25);
    expect(waits[2]).toBeGreaterThanOrEqual(45);
  });
});
