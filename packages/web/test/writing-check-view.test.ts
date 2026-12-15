import { describe, expect, it } from "vitest";
import { writingPill, writingSummary } from "../src/lib/writing-check-view.ts";

const base = { kind: "summary" as const, constraints: ["5 bullet points"], sourceChecked: true, problems: [] as string[], repaired: false };

describe("writing checks in a chat receipt", () => {
  it("is green when the reply matches, amber when issues are left", () => {
    expect(writingPill(base)).toEqual({ label: "Figures match the document ✓", ok: true });
    expect(writingPill({ ...base, repaired: true })).toEqual({ label: "Fixed figures to match the document ✓", ok: true });
    expect(writingPill({ ...base, sourceChecked: false, kind: "email", constraints: ["at most 120 words"] })).toEqual({ label: "Matches at most 120 words ✓", ok: true });
    expect(writingPill({ ...base, problems: ["a", "b"] })).toEqual({ label: "2 writing issues to check", ok: false });
  });

  it("says what was checked and what came of it", () => {
    expect(writingSummary(base)).toBe("Checked the limits you asked for (5 bullet points) and its figures and page numbers against the attached document. Everything matched.");
    expect(writingSummary({ ...base, sourceChecked: false, repaired: true })).toBe("Checked the limits you asked for (5 bullet points). The first draft missed; one repair pass fixed it.");
    expect(writingSummary({ ...base, constraints: [], problems: ["x"], repaired: true })).toBe(
      "Checked its figures and page numbers against the attached document. After one repair pass, still 1 issue to check before using the text.",
    );
  });
});
