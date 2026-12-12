import { describe, expect, it } from "vitest";
import { citationLabel, citationPill, citationSummary } from "../src/lib/citation-view.ts";

const check = (over: Partial<{ sources: number; citations: number; problems: string[]; repaired: boolean }>) => ({ sources: 2, citations: 3, problems: [], repaired: false, ...over });

describe("citation receipt", () => {
  it("is green only when citations were made and all matched", () => {
    expect(citationPill(check({}))).toEqual({ label: "3 citations checked ✓", ok: true });
    expect(citationPill(check({ repaired: true }))).toEqual({ label: "Fixed its citations ✓", ok: true });
    expect(citationPill(check({ problems: ["[4] isn't one of the 2 sources provided."] }))).toEqual({ label: "1 citation issue to check", ok: false });
    expect(citationPill(check({ citations: 0 }))).toEqual({ label: "No citations", ok: false });
    // academic mode with nothing to cite is not "all good"
    expect(citationPill(check({ sources: 0, citations: 0 }))).toEqual({ label: "No sources given: nothing cited", ok: false });
  });

  it("explains the result in one sentence, naming the real controls when there were no sources", () => {
    expect(citationSummary(check({}))).toBe("2 sources given. Every citation points to a source and page the model was shown.");
    expect(citationSummary(check({ problems: ["x"] }))).toBe("2 sources given. 1 issue to check before using the text.");
    expect(citationSummary(check({ citations: 0 }))).toBe("2 sources given. The reply didn't cite any of them.");
    expect(citationSummary(check({ sources: 0, citations: 0 }))).toBe("No sources were given, so nothing could be cited. Attach a PDF or tick Use my folder, then ask again.");
    expect(citationSummary(check({ repaired: true, problems: ["x", "y"] }))).toBe("2 sources given. After one repair pass, still 2 issues to check before using the text.");
  });

  it("names where a passage came from in words", () => {
    expect(citationLabel({ source: "papers/novak.pdf#page=6", startLine: 1, endLine: 4 })).toBe("papers/novak.pdf, page 6");
    expect(citationLabel({ source: "notes.md", startLine: 12, endLine: 20 })).toBe("notes.md, lines 12–20");
    expect(citationLabel({ source: "notes.md", startLine: 3, endLine: 3 })).toBe("notes.md, line 3");
    expect(citationLabel({ source: "notes.md" })).toBe("notes.md");
  });
});
