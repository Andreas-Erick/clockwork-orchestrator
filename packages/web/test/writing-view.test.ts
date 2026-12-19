import { describe, expect, it } from "vitest";
import type { ModelTaskStats, WritingSummary } from "@co/core";
import { comparisonVerdict, parseFacts, EMPTY_CASE_DRAFT, caseBodyFromDraft, judgeTrust, parseChecklist, parsePhrases, record, statsByTask } from "../src/lib/writing-view.ts";

const stat = (over: Partial<ModelTaskStats>): ModelTaskStats => ({
  task: "email_reply",
  provider: "ollama",
  model: "m",
  meanScore: null,
  answered: 1,
  outcomes: null,
  wins: 0,
  losses: 0,
  ties: 0,
  meanSeconds: 3,
  ...over,
});
const summary = (agreed: number, compared: number, comparisons = compared): WritingSummary => ({ stats: [], judgeAgreement: { agreed, compared }, comparisons, versionChoices: [] });

describe("writing bench view logic", () => {
  it("reads one checklist item per line, dropping bullets, numbers and blanks", () => {
    expect(parseChecklist("- Says yes\n\n2) Mentions Friday\n• ok\n  * Under 100 words  ")).toEqual(["Says yes", "Mentions Friday", "Under 100 words"]);
    expect(parseChecklist(Array.from({ length: 20 }, (_, i) => `Item ${i}`).join("\n"))).toHaveLength(12);
  });

  it("splits banned phrases on commas and lines, without duplicates", () => {
    expect(parsePhrases("ASAP, asap\nleverage ,  x, per my last email")).toEqual(["ASAP", "leverage", "per my last email"]);
  });

  it("explains what's missing from a case draft before sending it", () => {
    expect(caseBodyFromDraft(EMPTY_CASE_DRAFT)).toEqual({ problem: "Give the case a title." });
    expect(caseBodyFromDraft({ ...EMPTY_CASE_DRAFT, title: "T", instructions: "Do it", checklist: "  \n" })).toEqual({ problem: "Add at least one checklist item or fact: something a good answer does or says." });
    expect(caseBodyFromDraft({ ...EMPTY_CASE_DRAFT, title: " T ", instructions: "Do it", checklist: "- Says yes", bannedPhrases: "ASAP" })).toEqual({
      body: { title: "T", task: "email_reply", instructions: "Do it", material: "", checklist: ["Says yes"], facts: [], unanswerable: false, bannedPhrases: ["ASAP"] },
    });
  });

  it("groups results by task in the listed order, best score first", () => {
    const groups = statsByTask([
      stat({ task: "academic", model: "a", meanScore: 0.5 }),
      stat({ task: "email_reply", model: "b", meanScore: 0.4 }),
      stat({ task: "email_reply", model: "c", meanScore: 0.9 }),
      stat({ task: "email_reply", model: "d", meanScore: null }),
    ]);
    expect(groups.map((g) => [g.label, g.rows.map((r) => r.model)])).toEqual([
      ["Email replies", ["c", "b", "d"]],
      ["Academic writing", ["a"]],
    ]);
    expect(record(stat({}))).toBe("–");
    expect(record(stat({ wins: 3, losses: 1 }))).toBe("3 wins · 1 loss · 0 ties");
    expect(record(stat({ wins: 1, ties: 2 }))).toBe("1 win · 0 losses · 2 ties");
  });

  it("says how far the judge can be trusted from the user's own choices", () => {
    expect(judgeTrust(summary(0, 0))).toMatch(/^Pick the better answer a few times/);
    expect(judgeTrust(summary(0, 0, 4))).toMatch(/isn't known yet/);
    expect(judgeTrust(summary(2, 3))).toBe("The grading model agreed with your pick in 2 of 3 comparisons (67%): too few comparisons to tell yet.");
    expect(judgeTrust(summary(9, 10))).toMatch(/its scores are a good guide\.$/);
    expect(judgeTrust(summary(3, 10))).toMatch(/rely on your own comparisons, not its scores\.$/);
  });
});

describe("caseBodyFromDraft limits (code-breaker CB-A2)", () => {
  const ok = { title: "Reply", task: "email_reply" as const, instructions: "Reply politely.", material: "", checklist: "States the deadline", bannedPhrases: "", facts: "", unanswerable: false };
  it("accepts a test that only checks for guessing, and then ignores facts", () => {
    expect(caseBodyFromDraft({ ...ok, checklist: "" })).toHaveProperty("problem");
    expect(caseBodyFromDraft({ ...ok, checklist: "", facts: "42", unanswerable: true })).toMatchObject({ body: { unanswerable: true, facts: [] } });
  });
  it("names the limit in plain words before anything is sent", () => {
    expect(caseBodyFromDraft({ ...ok, material: "x".repeat(60_001) })).toEqual({ problem: "The material is longer than 60,000 characters. Keep the part the answer needs." });
    expect(caseBodyFromDraft({ ...ok, checklist: `States the deadline\n${"y".repeat(301)}` })).toEqual({ problem: "Checklist item 2 is longer than 300 characters. Split it into shorter checks." });
    expect(caseBodyFromDraft({ ...ok, bannedPhrases: `delve, ${"z".repeat(81)}` })).toEqual({ problem: "A phrase to avoid is longer than 80 characters. Shorten it." });
    expect(caseBodyFromDraft({ ...ok, title: "t".repeat(201) })).toEqual({ problem: "Keep the title under 200 characters." });
    expect(caseBodyFromDraft({ ...ok, instructions: "i".repeat(4_001) })).toEqual({ problem: "Keep what the model should do under 4,000 characters." });
    expect(caseBodyFromDraft(ok)).toHaveProperty("body");
  });
});

describe("comparing two versions of the app", () => {
  const c = { a: "Now", b: "No checks", repeats: 3, cases: 10, meanA: 0.8, meanB: 0.83, difference: 0.03, low: -0.05, high: 0.11, outcome: "unclear" as const, detectable: 0.11, uninformative: [], checks: 40, outcomes: null };

  it("says it can't tell, and how big a difference would have shown", () => {
    const v = comparisonVerdict(c);
    expect(v.label).toBe("Can't tell them apart");
    expect(v.detail).toContain("(+3 points, likely between −5 and +11)");
    expect(v.detail).toContain("about 11 points or more");
    expect(comparisonVerdict({ ...c, cases: 4, detectable: null }).detail).toContain("4 tests are too few");
    expect(comparisonVerdict({ ...c, outcome: "worse" })).toMatchObject({ label: "No checks is worse", tone: "danger" });
  });

  it("reads one fact per line, keeping alternative wordings together", () => {
    expect(parseFacts("74% | 74 percent\n\n 13 points \n13 points")).toEqual(["74% | 74 percent", "13 points"]);
  });
});
