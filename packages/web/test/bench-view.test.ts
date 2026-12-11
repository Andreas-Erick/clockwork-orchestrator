import { describe, expect, it } from "vitest";
import type { CalibrationStats, Certificate, HorologistCandidate } from "@co/core";
import {
  buildChatCase,
  candidateVerdict,
  certificateView,
  describeAssertion,
  diffTitles,
  draftToAssertion,
  defaultCaseTitle,
  horologistEstimateMs,
  regulatorDial,
  shortPhrase,
  suggestDraft,
  EMPTY_DRAFT,
} from "../src/lib/bench-view.ts";

const fmt = (iso: string) => iso.slice(0, 10);

describe("pin-as-test suggestion", () => {
  it("suggests the last number in the answer, with a tolerance matching how it was written", () => {
    expect(suggestDraft("Step 1: add them. The total is 1,234 apples.")).toMatchObject({ kind: "number_close", value: "1234", tolerance: "0" });
    expect(suggestDraft("Pi is about 3.14")).toMatchObject({ kind: "number_close", value: "3.14", tolerance: "0.01" });
    expect(suggestDraft("It drops to -4.5 degrees")).toMatchObject({ value: "-4.5", tolerance: "0.1" });
  });

  it("falls back to a short editable phrase from the first line, without Markdown markers", () => {
    expect(suggestDraft("## **Paris** is the capital of France.")).toMatchObject({ kind: "contains", value: "Paris is the capital of" });
    expect(shortPhrase("```js\nconsole.log(x)\n```\n- Use a map, not a list.")).toBe("Use a map, not a");
    expect(suggestDraft("")).toMatchObject({ kind: "contains", value: "" });
  });
});

describe("assertion form", () => {
  it("turns each draft into the assertion the server grades", () => {
    expect(draftToAssertion({ ...EMPTY_DRAFT, value: "  Paris " })).toEqual({ ok: true, assertion: { kind: "contains", value: "Paris" } });
    expect(draftToAssertion({ ...EMPTY_DRAFT, kind: "not_contains", value: "sorry", caseSensitive: true })).toEqual({
      ok: true,
      assertion: { kind: "not_contains", value: "sorry", caseSensitive: true },
    });
    expect(draftToAssertion({ ...EMPTY_DRAFT, kind: "number_close", value: "1,234.5", tolerance: "" })).toEqual({
      ok: true,
      assertion: { kind: "number_close", value: 1234.5, tolerance: 0 },
    });
    expect(draftToAssertion({ ...EMPTY_DRAFT, kind: "json_valid" })).toEqual({ ok: true, assertion: { kind: "json_valid" } });
  });

  it("rejects input the server would refuse, in plain words", () => {
    expect(draftToAssertion({ ...EMPTY_DRAFT, value: "   " })).toEqual({ ok: false, error: "Type the text to look for." });
    expect(draftToAssertion({ ...EMPTY_DRAFT, kind: "regex", value: "(" })).toMatchObject({ ok: false, error: expect.stringContaining("valid regular expression") });
    expect(draftToAssertion({ ...EMPTY_DRAFT, kind: "number_close", value: "abc" })).toMatchObject({ ok: false });
    expect(draftToAssertion({ ...EMPTY_DRAFT, kind: "number_close", value: "5", tolerance: "-1" })).toMatchObject({ ok: false });
    expect(draftToAssertion({ ...EMPTY_DRAFT, value: "x".repeat(401) })).toMatchObject({ ok: false });
  });

  it("builds a chat case, numbering the failing check when there are several", () => {
    const ok = buildChatCase({ title: "", prompt: "What is 17 × 49?\nShow work.", drafts: [{ ...EMPTY_DRAFT, kind: "number_close", value: "833" }], source: "pinned_chat" });
    expect(ok).toEqual({
      ok: true,
      body: { title: "What is 17 × 49?", role: "chat", input: { prompt: "What is 17 × 49?\nShow work." }, assertions: [{ kind: "number_close", value: 833, tolerance: 0 }], source: "pinned_chat" },
    });
    const bad = buildChatCase({ title: "t", prompt: "p", drafts: [{ ...EMPTY_DRAFT, value: "a" }, { ...EMPTY_DRAFT, value: "" }], source: "user" });
    expect(bad).toEqual({ ok: false, error: "Check 2: Type the text to look for." });
    expect(buildChatCase({ title: "t", prompt: "  ", drafts: [{ ...EMPTY_DRAFT, value: "a" }], source: "user" })).toMatchObject({ ok: false });
    expect(buildChatCase({ title: "t", prompt: "p", drafts: [], source: "user" })).toMatchObject({ ok: false });
  });

  it("titles a case from the prompt's first line, cut at 80 characters", () => {
    expect(defaultCaseTitle("x".repeat(200))).toHaveLength(80);
    expect(defaultCaseTitle("x".repeat(200)).endsWith("…")).toBe(true);
  });

  it("describes every assertion kind in plain words", () => {
    expect(describeAssertion({ kind: "number_close", value: 837, tolerance: 0 })).toBe("has the number 837");
    expect(describeAssertion({ kind: "number_close", value: 3.14, tolerance: 0.01 })).toBe("has a number within ±0.01 of 3.14");
    expect(describeAssertion({ kind: "plan_max_steps", max: 1 })).toBe("at most 1 step");
    expect(describeAssertion({ kind: "plan_uses_tool", tool: "fs_read" })).toBe("plan uses fs_read");
  });
});

describe("run diff", () => {
  it("names cases by title and never shows a bare id for a deleted case", () => {
    const cases = [
      { id: "a", title: "Sum of primes" },
      { id: "b", title: "JSON reply" },
    ];
    const v = diffTitles({ previousRunId: "00000000-0000-4000-8000-000000000000", fixed: ["a"], regressed: ["gone"], added: ["b"] }, cases);
    expect(v).toEqual({ fixed: ["Sum of primes"], regressed: ["A case deleted since"], added: ["JSON reply"], hasPrevious: true });
    expect(diffTitles({ previousRunId: null, fixed: [], regressed: [], added: ["a"] }, cases).hasPrevious).toBe(false);
  });
});

describe("certificates", () => {
  const base: Certificate = {
    provider: "ollama",
    model: "qwen3:8b",
    status: "certified",
    passRate: 0.9,
    runId: "00000000-0000-4000-8000-000000000000",
    certifiedAt: "2026-12-10T10:00:00.000Z",
    engineVersion: "0.40.1",
    reason: null,
  };

  it("labels each status and shows a picker badge only for tested models", () => {
    expect(certificateView(base, fmt)).toMatchObject({ label: "Certified", tone: "ok", detail: "90% passed on 2026-12-10 · engine 0.40.1", badge: "Certified" });
    expect(certificateView({ ...base, status: "recertify", reason: "The engine changed from 0.40.1 to 0.40.2." }, fmt)).toMatchObject({
      label: "Re-certify",
      detail: "The engine changed from 0.40.1 to 0.40.2.",
      badge: "Re-certify",
    });
    expect(certificateView({ ...base, status: "failed", passRate: 0.5 }, fmt)).toMatchObject({ label: "Below the bar", detail: "50% passed on 2026-12-10; certifying needs 80%" });
    expect(certificateView({ ...base, status: "none", passRate: null }, fmt)).toMatchObject({ label: "Not tested", badge: null });
    expect(certificateView(undefined, fmt)).toMatchObject({ label: "Not tested", badge: null });
  });
});

describe("regulator dial", () => {
  const stats = (over: Partial<CalibrationStats>): CalibrationStats => ({
    provider: "ollama",
    model: "m",
    samples: 20,
    meanConfidence: 0.9,
    passRate: 0.7,
    overconfidencePct: 20,
    escalationThreshold: 0.62,
    ...over,
  });

  it("states the calibration gap in the direction it runs", () => {
    expect(regulatorDial(stats({}))).toMatchObject({ confidencePct: 90, passPct: 70, calibration: "Runs 20% over-confident", tone: "warn" });
    expect(regulatorDial(stats({ overconfidencePct: -12.4 })).calibration).toBe("Runs 12% under-confident");
    expect(regulatorDial(stats({ overconfidencePct: 2 })).calibration).toBe("Confidence matches results");
    expect(regulatorDial(stats({ samples: 0, overconfidencePct: 0 })).calibration).toBe("No samples yet");
  });

  it("shows the threshold only once it is measured, and says why when it isn't", () => {
    expect(regulatorDial(stats({})).threshold).toBe("Asks for a closer check below 62% confidence");
    expect(regulatorDial(stats({ samples: 5, escalationThreshold: null })).threshold).toBe("Needs more samples (min 8)");
    expect(regulatorDial(stats({ samples: 30, escalationThreshold: null })).threshold).toMatch(/^No threshold yet/);
    expect(regulatorDial(stats({ samples: 1 })).samples).toBe("1 sample");
  });
});

describe("horologist", () => {
  const cand = (over: Partial<HorologistCandidate>): HorologistCandidate => ({
    proposal: { role: "planner", instructions: "x", rationale: "y" },
    baselinePassRate: 0.5,
    candidatePassRate: 0.8,
    wins: 6,
    losses: 0,
    significant: true,
    ...over,
  });

  it("offers Accept only for a gain that clears the significance test", () => {
    expect(candidateVerdict(cand({}))).toEqual({ label: "Real gain", tone: "ok", acceptable: true });
    expect(candidateVerdict(cand({ significant: false }))).toMatchObject({ label: "Within noise", acceptable: false });
    expect(candidateVerdict(cand({ candidatePassRate: 0.4 }))).toMatchObject({ label: "Worse", acceptable: false });
    expect(candidateVerdict(cand({ candidatePassRate: 0.5, significant: false }))).toMatchObject({ label: "No change", acceptable: false });
  });

  it("estimates time with the server's formula: cases × repeats × (budget + baseline) calls", () => {
    expect(horologistEstimateMs(4, 3, 6)).toBe(4 * 3 * 7 * 8_000);
    expect(horologistEstimateMs(0, 3, 6)).toBe(0);
  });
});
