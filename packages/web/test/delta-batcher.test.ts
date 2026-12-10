import { describe, expect, it } from "vitest";
import { createDeltaBatcher } from "../src/lib/delta-batcher.ts";

function harness() {
  const applied: [string, string][] = [];
  const frames = new Map<number, () => void>();
  let next = 1;
  const batcher = createDeltaBatcher(
    (t, th) => applied.push([t, th]),
    (cb) => (frames.set(next, cb), next++),
    (id) => frames.delete(id),
  );
  const runFrame = () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const cb of pending) cb();
  };
  return { applied, frames, batcher, runFrame };
}

describe("createDeltaBatcher", () => {
  it("applies a burst of tokens as one update per frame, in order", () => {
    const { applied, frames, batcher, runFrame } = harness();
    for (const tok of ["Hel", "lo", " wor", "ld"]) batcher.push("text", tok);
    batcher.push("thinking", "hmm");
    expect(applied).toEqual([]);
    expect(frames.size).toBe(1); // one frame scheduled, not five
    runFrame();
    expect(applied).toEqual([["Hello world", "hmm"]]);
  });

  it("flushes pending text synchronously before another event, and cancels the frame", () => {
    const { applied, frames, batcher } = harness();
    batcher.push("text", "partial");
    batcher.flush();
    expect(applied).toEqual([["partial", ""]]);
    expect(frames.size).toBe(0);
    batcher.flush();
    expect(applied).toHaveLength(1); // nothing pending, no empty update
  });

  it("discard drops pending deltas", () => {
    const { applied, frames, batcher, runFrame } = harness();
    batcher.push("text", "x");
    batcher.discard();
    runFrame();
    expect(applied).toEqual([]);
    expect(frames.size).toBe(0);
  });
});
