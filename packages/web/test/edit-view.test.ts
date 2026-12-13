import { describe, expect, it } from "vitest";
import { applyEdits, type SuggestedEdit } from "@co/core";
import { acceptedOf, segmentsOf, tally, type EditStatus } from "../src/lib/edit-view.ts";

const text = "Their going home. It was very very good.";
const edits: SuggestedEdit[] = [
  { id: "a", start: 0, end: 11, original: "Their going", replace: "They're going", reason: "wrong word" },
  { id: "b", start: 25, end: 34, original: "very very", replace: "very", reason: "repetition" },
];

describe("inline edit review", () => {
  it("cuts the text into plain runs and edits, keeping every character", () => {
    const segs = segmentsOf(text, edits, new Map());
    expect(segs.map((s) => s.kind)).toEqual(["edit", "text", "edit", "text"]);
    expect(segs.map((s) => (s.kind === "text" ? s.text : s.edit.original)).join("")).toBe(text);
  });

  it("applies only accepted edits and counts each state", () => {
    const status = new Map<string, EditStatus>([["b", "accepted"], ["a", "rejected"]]);
    expect(applyEdits(text, acceptedOf(edits, status))).toBe("Their going home. It was very good.");
    expect(tally(edits, status)).toEqual({ pending: 0, accepted: 1, rejected: 1 });
    expect(tally(edits, new Map())).toEqual({ pending: 2, accepted: 0, rejected: 0 });
  });
});
