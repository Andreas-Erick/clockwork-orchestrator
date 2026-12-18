import { describe, expect, it } from "vitest";
import type { SuggestedEdit } from "@co/core";
import { changedParagraphs, monthLine } from "../src/lib/lesson-view.ts";

const edit = (text: string, original: string, replace: string): SuggestedEdit => {
  const start = text.indexOf(original);
  return { id: original, start, end: start + original.length, original, replace, reason: "r" };
};

describe("what the editor remembers", () => {
  const text = "A private paragraph.\n\nThis is realy long.\n\nAnother one stays.";
  it("keeps only the paragraphs that changed", () => {
    expect(changedParagraphs(text, [edit(text, "realy", "really")])).toEqual({ draft: "This is realy long.", approved: "This is really long." });
    expect(changedParagraphs(text, [])).toBeNull();
  });

  it("describes a month in plain words", () => {
    expect(monthLine({ month: "2026-12", kind: "email_reply", approvals: 12, meanChanged: 0.18 })).toBe("December 2026 · Email reply: you changed 18% of the words on average, over 12 drafts");
  });
});
