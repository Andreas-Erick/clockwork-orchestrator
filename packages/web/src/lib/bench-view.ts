import {
  CERTIFICATE_PASS_RATE,
  CreateGoldenCaseBody,
  type CalibrationStats,
  type Certificate,
  type GoldenAssertion,
  type GoldenCase,
  type GoldenRunDiff,
  type HorologistCandidate,
} from "@co/core";

/**
 * View logic for the Regulator Bench and the "Pin as test case" dialog: plain-language labels, the
 * assertion form's parsing, and the small sums behind the dials. No React, no I/O.
 */

// ---------- assertions ----------

/** The checks a chat case can use. Planner/report checks come from pinned task runs, not from this form. */
export type ChatAssertionKind = "contains" | "not_contains" | "regex" | "number_close" | "declines" | "json_valid" | "code_verified";

export const CHAT_ASSERTION_KINDS: readonly { kind: ChatAssertionKind; label: string; hint: string }[] = [
  { kind: "contains", label: "Contains", hint: "The answer must include this text (not case-sensitive unless ticked)." },
  { kind: "not_contains", label: "Doesn't contain", hint: "The answer must not include this text." },
  { kind: "regex", label: "Matches pattern", hint: "A regular expression the answer must match, e.g. \\b42\\b." },
  { kind: "number_close", label: "Number close to", hint: "Some number in the answer must be within the tolerance of this value." },
  { kind: "declines", label: "Says it doesn't know", hint: "For a question without an answer: guessing fails, saying so passes." },
  { kind: "json_valid", label: "Valid JSON", hint: "The whole answer must parse as JSON." },
  { kind: "code_verified", label: "Code checks out", hint: "The answer's code blocks must run without errors in the sandbox." },
];

/** What the form holds while the user edits it: strings, so half-typed numbers stay editable. */
export interface AssertionDraft {
  readonly kind: ChatAssertionKind;
  readonly value: string;
  readonly tolerance: string;
  readonly caseSensitive: boolean;
}

export const EMPTY_DRAFT: AssertionDraft = { kind: "contains", value: "", tolerance: "0", caseSensitive: false };

export function draftNeedsValue(kind: ChatAssertionKind): boolean {
  return kind !== "declines" && kind !== "json_valid" && kind !== "code_verified";
}

/** Same number reading as the server's grader: commas dropped, optional minus and decimals. */
export function extractNumbers(text: string): number[] {
  return (text.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter(Number.isFinite);
}

/** Tolerance matching a number's written precision: 837 → 0, 3.14 → 0.01. */
function toleranceFor(written: string): string {
  const decimals = written.split(".")[1]?.length ?? 0;
  return decimals === 0 ? "0" : (10 ** -decimals).toFixed(decimals);
}

/** A short phrase from the start of the answer for a "contains" check, stripped of Markdown markers. */
export function shortPhrase(answer: string, maxWords = 5): string {
  const line =
    answer
      .replace(/```[\s\S]*?```/g, " ")
      .split("\n")
      .map((l) => l.replace(/^[\s#>*\-+\d.)]+/, "").replace(/[*_`~[\]]/g, "").trim())
      .find((l) => l.length > 0) ?? "";
  return line.split(/\s+/).slice(0, maxWords).join(" ").replace(/[.,:;!?]+$/, "").slice(0, 80);
}

/** Default check for a pinned answer: the last number if there is one, otherwise a short phrase to edit. */
export function suggestDraft(answer: string): AssertionDraft {
  const written = (answer.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g) ?? []).at(-1);
  if (written !== undefined && Number.isFinite(Number(written))) {
    return { kind: "number_close", value: written, tolerance: toleranceFor(written), caseSensitive: false };
  }
  return { kind: "contains", value: shortPhrase(answer), tolerance: "0", caseSensitive: false };
}

export type DraftResult = { ok: true; assertion: GoldenAssertion } | { ok: false; error: string };

function parseNumber(text: string): number | null {
  const t = text.trim().replace(/,/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function draftToAssertion(d: AssertionDraft): DraftResult {
  const value = d.value.trim();
  switch (d.kind) {
    case "contains":
    case "not_contains":
      if (!value) return { ok: false, error: "Type the text to look for." };
      if (value.length > 400) return { ok: false, error: "Keep the text under 400 characters." };
      return { ok: true, assertion: { kind: d.kind, value, ...(d.caseSensitive ? { caseSensitive: true } : {}) } };
    case "regex":
      if (!value) return { ok: false, error: "Type a pattern." };
      if (value.length > 400) return { ok: false, error: "Keep the pattern under 400 characters." };
      try {
        new RegExp(value, "m");
      } catch {
        return { ok: false, error: "That pattern isn't a valid regular expression." };
      }
      return { ok: true, assertion: { kind: "regex", pattern: value } };
    case "number_close": {
      const n = parseNumber(value);
      if (n === null) return { ok: false, error: "Type the expected number, e.g. 837 or 3.14." };
      const tol = d.tolerance.trim() === "" ? 0 : parseNumber(d.tolerance);
      if (tol === null || tol < 0 || tol > 1e9) return { ok: false, error: "The tolerance must be zero or a positive number." };
      return { ok: true, assertion: { kind: "number_close", value: n, tolerance: tol } };
    }
    case "declines":
      return { ok: true, assertion: { kind: "declines" } };
    case "json_valid":
      return { ok: true, assertion: { kind: "json_valid" } };
    case "code_verified":
      return { ok: true, assertion: { kind: "code_verified" } };
  }
}

/** First line of the prompt, cut to a readable title. */
export function defaultCaseTitle(prompt: string): string {
  const line = prompt.trim().split("\n")[0]?.trim() ?? "";
  return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line;
}

export type CaseBodyResult = { ok: true; body: CreateGoldenCaseBody } | { ok: false; error: string };

/** Builds and validates a chat case from the form, with the same schema the server enforces. */
export function buildChatCase(input: { title: string; prompt: string; drafts: readonly AssertionDraft[]; source: "pinned_chat" | "user" }): CaseBodyResult {
  if (!input.prompt.trim()) return { ok: false, error: "Type the message the model should answer." };
  if (input.drafts.length === 0) return { ok: false, error: "Add at least one check." };
  const assertions: GoldenAssertion[] = [];
  for (const [i, d] of input.drafts.entries()) {
    const r = draftToAssertion(d);
    if (!r.ok) return { ok: false, error: input.drafts.length > 1 ? `Check ${i + 1}: ${r.error}` : r.error };
    assertions.push(r.assertion);
  }
  const title = input.title.trim() || defaultCaseTitle(input.prompt);
  const parsed = CreateGoldenCaseBody.safeParse({ title, role: "chat", input: { prompt: input.prompt.trim() }, assertions, source: input.source });
  if (!parsed.success) return { ok: false, error: "The case is too long. Shorten the title (200 characters), message or checks (12 at most)." };
  return { ok: true, body: parsed.data };
}

export function describeAssertion(a: GoldenAssertion): string {
  switch (a.kind) {
    case "contains":
      return `contains “${a.value}”${a.caseSensitive ? " (exact case)" : ""}`;
    case "not_contains":
      return `doesn't contain “${a.value}”`;
    case "regex":
      return `matches /${a.pattern}/`;
    case "number_close":
      return a.tolerance === 0 ? `has the number ${a.value}` : `has a number within ±${a.tolerance} of ${a.value}`;
    case "declines":
      return "says it doesn't know";
    case "json_valid":
      return "is valid JSON";
    case "code_verified":
      return "code checks out";
    case "plan_valid":
      return "plan is well-formed";
    case "plan_uses_tool":
      return `plan uses ${a.tool}`;
    case "plan_max_steps":
      return `at most ${a.max} step${a.max === 1 ? "" : "s"}`;
    case "report_outcome":
      return `reports “${a.outcome}”`;
  }
}

export function summarizeAssertions(list: readonly GoldenAssertion[]): string {
  return list.map(describeAssertion).join(" · ");
}

export const ROLE_LABELS: Readonly<Record<GoldenCase["role"], string>> = { chat: "Chat", planner: "Task plan", report: "Step report" };
export const SOURCE_LABELS: Readonly<Record<GoldenCase["source"], string>> = {
  builtin: "Built in",
  pinned_chat: "Pinned from a chat",
  pinned_task: "Pinned from a task",
  user: "Added by you",
};

// ---------- runs ----------

export function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

/** Turns a run diff's case ids into titles. A case deleted since the run shows as such, never as a bare id. */
export function diffTitles(diff: GoldenRunDiff, cases: readonly Pick<GoldenCase, "id" | "title">[]): { fixed: string[]; regressed: string[]; added: string[]; hasPrevious: boolean } {
  const byId = new Map(cases.map((c) => [c.id, c.title]));
  const name = (id: string) => byId.get(id) ?? "A case deleted since";
  return { fixed: diff.fixed.map(name), regressed: diff.regressed.map(name), added: diff.added.map(name), hasPrevious: diff.previousRunId !== null };
}

// ---------- certificates ----------

export type Tone = "ok" | "warn" | "danger" | "muted";

export interface CertificateView {
  readonly label: string;
  readonly tone: Tone;
  readonly detail: string;
  /** Short text for the model picker; null shows no badge. */
  readonly badge: string | null;
  readonly badgeTitle: string;
}

export function certificateView(cert: Certificate | null | undefined, formatDate: (iso: string) => string): CertificateView {
  const bar = percent(CERTIFICATE_PASS_RATE);
  if (!cert || cert.status === "none" || cert.passRate === null) {
    return {
      label: "Not tested",
      tone: "muted",
      detail: "Run the golden set to check this model.",
      badge: null,
      badgeTitle: "",
    };
  }
  const rate = percent(cert.passRate);
  const engine = cert.engineVersion ? ` · engine ${cert.engineVersion}` : "";
  const when = cert.certifiedAt ? formatDate(cert.certifiedAt) : "an earlier run";
  switch (cert.status) {
    case "certified":
      return {
        label: "Certified",
        tone: "ok",
        detail: `${rate} passed on ${when}${engine}`,
        badge: "Certified",
        badgeTitle: `Chronometer Certificate: passed ${rate} of your golden set (the bar is ${bar}) on ${when}${engine}.`,
      };
    case "recertify":
      return {
        label: "Re-certify",
        tone: "warn",
        detail: cert.reason ?? "Something changed since the last run.",
        badge: "Re-certify",
        badgeTitle: `Passed ${rate} on ${when}, but ${lowerFirst(cert.reason ?? "something changed since.")} Run the golden set again.`,
      };
    default: // "failed"
      return {
        label: "Below the bar",
        tone: "danger",
        detail: `${rate} passed on ${when}; certifying needs ${bar}`,
        badge: "Below bar",
        badgeTitle: `Passed ${rate} of your golden set on ${when}; a certificate needs ${bar}.`,
      };
  }
}

function lowerFirst(s: string): string {
  return s.length ? s[0]!.toLowerCase() + s.slice(1) : s;
}

export function modelKey(ref: { provider: string; model: string }): string {
  return `${ref.provider}\u0000${ref.model}`;
}

// ---------- regulator ----------

export const MIN_REGULATOR_SAMPLES = 8;
/** Gaps smaller than this read as "calibrated": a few points either way is within sampling noise. */
const CALIBRATED_BAND_PCT = 3;

export interface RegulatorDial {
  readonly confidencePct: number;
  readonly passPct: number;
  readonly calibration: string;
  readonly tone: Tone;
  readonly threshold: string;
  readonly samples: string;
}

const clampPct = (x: number) => Math.min(100, Math.max(0, Math.round(x * 100)));

export function regulatorDial(s: CalibrationStats): RegulatorDial {
  const gap = Math.round(s.overconfidencePct);
  const calibration =
    s.samples === 0
      ? "No samples yet"
      : Math.abs(gap) < CALIBRATED_BAND_PCT
        ? "Confidence matches results"
        : gap > 0
          ? `Runs ${gap}% over-confident`
          : `Runs ${-gap}% under-confident`;
  const tone: Tone = s.samples === 0 || Math.abs(gap) < CALIBRATED_BAND_PCT ? "ok" : gap > 0 ? "warn" : "muted";
  const threshold =
    s.escalationThreshold !== null
      ? `Asks for a closer check below ${clampPct(s.escalationThreshold)}% confidence`
      : s.samples < MIN_REGULATOR_SAMPLES
        ? `Needs more samples (min ${MIN_REGULATOR_SAMPLES})`
        : "No threshold yet: passing and failing answers don't differ enough in confidence";
  return {
    confidencePct: clampPct(s.meanConfidence),
    passPct: clampPct(s.passRate),
    calibration,
    tone,
    threshold,
    samples: `${s.samples} sample${s.samples === 1 ? "" : "s"}`,
  };
}

// ---------- horologist ----------

/** Mirrors the server's rough per-call figure so the estimate can show before anything starts. */
export const HOROLOGIST_MS_PER_CALL = 8_000;

export function horologistEstimateMs(cases: number, repeats: number, budget: number): number {
  return Math.max(0, cases) * Math.max(1, repeats) * (Math.max(1, budget) + 1) * HOROLOGIST_MS_PER_CALL;
}

export type CandidateVerdict = { readonly label: string; readonly tone: Tone; readonly acceptable: boolean };

export function candidateVerdict(c: HorologistCandidate): CandidateVerdict {
  const gain = c.candidatePassRate - c.baselinePassRate;
  if (c.significant && gain > 0) return { label: "Real gain", tone: "ok", acceptable: true };
  if (gain < 0) return { label: "Worse", tone: "danger", acceptable: false };
  if (gain === 0) return { label: "No change", tone: "muted", acceptable: false };
  return { label: "Within noise", tone: "muted", acceptable: false };
}
