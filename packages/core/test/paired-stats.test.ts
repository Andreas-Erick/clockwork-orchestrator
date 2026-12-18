import { describe, expect, it } from "vitest";
import { pairedDifference, seededRandom, signTestTwoSided } from "../src/index.ts";

describe("paired comparison on few cases", () => {
  it("finds a clear gain, the same size as the data show, and the same interval every time", () => {
    const cases = Array.from({ length: 10 }, (_, i) => ({ a: [0.5 + (i % 3) * 0.02], b: [0.7 + (i % 2) * 0.02] }));
    const d = pairedDifference(cases)!;
    expect(d.outcome).toBe("better");
    expect(d.difference).toBeCloseTo(0.192, 3);
    expect(d.low).toBeGreaterThan(0.15);
    expect(pairedDifference(cases)).toEqual(d);
    expect(pairedDifference(cases.map((c) => ({ a: c.b, b: c.a })))!.outcome).toBe("worse");
  });

  it("never gives a verdict on fewer than six cases, and ignores cases one side didn't answer", () => {
    const strong = Array.from({ length: 5 }, () => ({ a: [0], b: [1] }));
    expect(pairedDifference(strong)).toMatchObject({ cases: 5, outcome: "unclear", detectable: null });
    expect(pairedDifference([...strong, { a: [], b: [1] }])!.cases).toBe(5);
    expect(pairedDifference([{ a: [], b: [] }])).toBeNull();
  });

  it("calls two equal versions different in about 1 run of 20, not more", () => {
    const random = seededRandom(3);
    let wrong = 0;
    const RUNS = 400;
    for (let r = 0; r < RUNS; r++) {
      // Eight cases of random difficulty, ten checks each, three repeats: the size of a real run.
      const cases = Array.from({ length: 8 }, () => {
        const p = 0.5 + random() * 0.5;
        const score = () => Array.from({ length: 10 }, () => (random() < p ? 1 : 0)).reduce<number>((s, x) => s + x, 0) / 10;
        return { a: [score(), score(), score()], b: [score(), score(), score()] };
      });
      if (pairedDifference(cases, r)!.outcome !== "unclear") wrong++;
    }
    expect(wrong / RUNS).toBeLessThan(0.08);
  });

  it("needs 21 of 30 blind choices to show a preference", () => {
    expect(signTestTwoSided(21, 9)).toBeLessThan(0.05);
    expect(signTestTwoSided(20, 10)).toBeGreaterThan(0.05);
  });
});
