import { describe, expect, it } from "vitest";
import { triageLine, usualTitle } from "../src/lib/triage-view.ts";

describe("how well sorting works, in words", () => {
  it("says what is missing, then what was measured", () => {
    expect(triageLine({ total: 12, accuracy: null })).toContain("From 200 decisions on");
    const accuracy = { tested: 40, proposals: 0.5, senders: 0.7, words: 0.75, wordsWronglyArchived: 3, wordsUsed: false };
    expect(triageLine({ total: 210, accuracy })).toBe(
      "On your newest 40 decisions: the model's proposals matched 50%, going by the sender 70%, going by the words 75%. Going by the words would have archived 3 you kept. Words aren't clearly better than the sender, so they aren't used.",
    );
    expect(usualTitle({ basis: "words", times: 0 })).toContain("It can be wrong");
  });
});
