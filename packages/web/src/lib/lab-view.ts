import type { AnswerOutcome, BenchRunSummary, OutcomeCounts } from "@co/core";

export const OUTCOME_LABELS: Readonly<Record<AnswerOutcome, string>> = { right: "Right", wrong: "Wrong", declined: "Said it didn't know" };
export const OUTCOME_MARKS: Readonly<Record<AnswerOutcome, string>> = { right: "✓", wrong: "✕", declined: "?" };

/** "21 right · 2 wrong · 1 didn't know". Wrong and not knowing stay apart: only one of them misleads. */
export const outcomeLine = (o: OutcomeCounts): string => `${o.right} right · ${o.wrong} wrong · ${o.declined} didn't know`;

const points = (x: number): string => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(Math.round(x * 100))}`;

/** What the run shows about the app, in a sentence. "Can't tell" is a real result. */
export function labVerdict(s: Pick<BenchRunSummary, "verdict" | "difference" | "low" | "high" | "totalCases" | "model">): { label: string; tone: "ok" | "danger" | "muted"; detail: string } {
  const range = `${points(s.difference)} points with Clockwork, likely between ${points(s.low)} and ${points(s.high)}, on ${s.totalCases} question${s.totalCases === 1 ? "" : "s"}.`;
  if (s.verdict === "better") return { label: `Clockwork helps ${s.model}`, tone: "ok", detail: range };
  if (s.verdict === "worse") return { label: `${s.model} does better alone`, tone: "danger", detail: range };
  return { label: "Can't tell them apart", tone: "muted", detail: `${range} The difference could be chance.` };
}
