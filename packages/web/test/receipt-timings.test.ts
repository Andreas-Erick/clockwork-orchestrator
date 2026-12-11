import { describe, expect, it } from "vitest";
import { formatDuration, promptTokensNote, timingSegments } from "../src/lib/receipt-timings.ts";

describe("receipt complications", () => {
  it("lists the parts of the turn in a fixed order with plain labels, leaving out parts that took no time", () => {
    const segs = timingSegments({ queueMs: 0, swapMs: 4200, prefillMs: 310, decodeMs: 2400, toolMs: 0 });
    expect(segs.map((s) => [s.label, s.ms])).toEqual([
      ["Model load", 4200],
      ["Reading prompt", 310],
      ["Writing", 2400],
    ]);
    expect(timingSegments({ queueMs: 1500, swapMs: 0, prefillMs: 0, decodeMs: 0, toolMs: 80 }).map((s) => s.label)).toEqual(["Queue", "Tools"]);
    expect(timingSegments({ queueMs: 0.4, swapMs: 0, prefillMs: 0, decodeMs: 0, toolMs: 0 })).toEqual([]);
  });

  it("formats durations for people and notes cached prompt tokens only when the engine reported them", () => {
    expect(formatDuration(850)).toBe("850 ms");
    expect(formatDuration(1234)).toBe("1.2 s");
    expect(formatDuration(42_000)).toBe("42 s");
    expect(formatDuration(125_000)).toBe("2 min 5 s");
    expect(formatDuration(Number.NaN)).toBe("—");
    const base = { queueMs: 0, swapMs: 0, prefillMs: 10, decodeMs: 10, toolMs: 0 };
    expect(promptTokensNote(base)).toBeUndefined();
    expect(promptTokensNote({ ...base, promptTokens: 3400 })).toBe(`${(3400).toLocaleString()} prompt tokens`);
    expect(promptTokensNote({ ...base, promptTokens: 3400, cachedPromptTokens: 3000 })).toBe(
      `${(3400).toLocaleString()} prompt tokens (${(3000).toLocaleString()} reused from cache)`,
    );
  });
});
