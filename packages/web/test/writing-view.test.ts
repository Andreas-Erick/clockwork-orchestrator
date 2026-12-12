import { describe, expect, it } from "vitest";
import type { ModelTaskStats, WritingSummary } from "@co/core";
import { EMPTY_CASE_DRAFT, caseBodyFromDraft, judgeTrust, parseChecklist, parsePhrases, record, statsByTask } from "../src/lib/writing-view.ts";

const stat = (over: Partial<ModelTaskStats>): ModelTaskStats => ({
  task: "email_reply",
  provider: "ollama",
  model: "m",
  meanScore: null,
  answered: 1,
  wins: 0,
  losses: 0,
  ties: 0,
  meanSeconds: 3,
  ...over,
});
const summary = (agreed: number, compared: number, comparisons = compared): WritingSummary => ({ stats: [], judgeAgreement: { agreed, compared }, comparisons });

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
    expect(caseBodyFromDraft({ ...EMPTY_CASE_DRAFT, title: "T", instructions: "Do it", checklist: "  \n" })).toEqual({ problem: "Add at least one checklist item: something a good answer does." });
    expect(caseBodyFromDraft({ ...EMPTY_CASE_DRAFT, title: " T ", instructions: "Do it", checklist: "- Says yes", bannedPhrases: "ASAP" })).toEqual({
      body: { title: "T", task: "email_reply", instructions: "Do it", material: "", checklist: ["Says yes"], bannedPhrases: ["ASAP"] },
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
  const ok = { title: "Reply", task: "email_reply" as const, instructions: "Reply politely.", material: "", checklist: "States the deadline", bannedPhrases: "" };
  it("names the limit in plain words before anything is sent", () => {
    expect(caseBodyFromDraft({ ...ok, material: "x".repeat(60_001) })).toEqual({ problem: "The material is longer than 60,000 characters. Keep the part the answer needs." });
    expect(caseBodyFromDraft({ ...ok, checklist: `States the deadline\n${"y".repeat(301)}` })).toEqual({ problem: "Checklist item 2 is longer than 300 characters. Split it into shorter checks." });
    expect(caseBodyFromDraft({ ...ok, bannedPhrases: `delve, ${"z".repeat(81)}` })).toEqual({ problem: "A phrase to avoid is longer than 80 characters. Shorten it." });
    expect(caseBodyFromDraft({ ...ok, title: "t".repeat(201) })).toEqual({ problem: "Keep the title under 200 characters." });
    expect(caseBodyFromDraft({ ...ok, instructions: "i".repeat(4_001) })).toEqual({ problem: "Keep what the model should do under 4,000 characters." });
    expect(caseBodyFromDraft(ok)).toHaveProperty("body");
  });
});
