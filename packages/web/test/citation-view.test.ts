import { describe, expect, it } from "vitest";
import { citationPill, citationSummary } from "../src/lib/citation-view.ts";

const check = (over: Partial<{ sources: number; citations: number; problems: string[]; repaired: boolean }>) => ({ sources: 2, citations: 3, problems: [], repaired: false, ...over });

describe("citation receipt", () => {
  it("is green only when every citation matched, and says when it had to repair them", () => {
    expect(citationPill(check({}))).toEqual({ label: "3 citations checked ✓", ok: true });
    expect(citationPill(check({ repaired: true }))).toEqual({ label: "Fixed its citations ✓", ok: true });
    expect(citationPill(check({ problems: ["[4] isn't one of the 2 sources provided."] }))).toEqual({ label: "1 citation issue to check", ok: false });
    expect(citationPill(check({ citations: 0 }))).toEqual({ label: "No citations", ok: false });
  });

  it("explains the result in one sentence, including when there were no sources", () => {
    expect(citationSummary(check({}))).toBe("2 sources given. Every citation points to a source and page the model was shown.");
    expect(citationSummary(check({ problems: ["x"] }))).toBe("2 sources given. 1 issue to check before using the text.");
    expect(citationSummary(check({ sources: 0, citations: 0 }))).toMatch(/^No sources were given/);
    expect(citationSummary(check({ repaired: true, problems: ["x", "y"] }))).toBe("2 sources given. After one repair pass, still 2 issues to check before using the text.");
  });
});
