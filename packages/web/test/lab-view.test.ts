import { describe, expect, it } from "vitest";
import { labVerdict, outcomeLine } from "../src/lib/lab-view.ts";

const run = { model: "m", totalCases: 24, difference: 0.08, low: -0.04, high: 0.2 };

describe("what a test of the model shows", () => {
  it("claims a gain only when the interval does", () => {
    expect(labVerdict({ ...run, verdict: "unclear" })).toMatchObject({ label: "Can't tell them apart", tone: "muted", detail: expect.stringContaining("+8 points with Clockwork, likely between −4 and +20, on 24 questions") });
    expect(labVerdict({ ...run, low: -0.001, verdict: "unclear" }).detail).toContain("between 0 and +20");
    expect(labVerdict({ ...run, verdict: "better" }).label).toBe("Clockwork helps m");
    expect(labVerdict({ ...run, verdict: "worse" })).toMatchObject({ label: "m does better alone", tone: "danger" });
  });
  it("keeps wrong and not knowing apart", () => expect(outcomeLine({ right: 3, wrong: 2, declined: 1 })).toBe("3 right · 2 wrong · 1 didn't know"));
});
