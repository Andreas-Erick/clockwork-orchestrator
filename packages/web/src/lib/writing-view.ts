import { WRITING_TASK_LABELS, type ModelTaskStats, type WritingCase, type WritingCaseBody, type WritingComparison, type WritingSummary, type WritingTask } from "@co/core";

/** One checklist item per line; blank lines and list bullets are dropped; at most 12. */
export function parseChecklist(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((l) => l.length >= 3)
    .slice(0, 12);
}

/** One fact per line; "74% | 74 percent" accepts either wording. At most 20. */
export function parseFacts(text: string): string[] {
  return [...new Set(text.split(/\r?\n/).map((l) => l.trim().slice(0, 200)).filter(Boolean))].slice(0, 20);
}

/** A share as signed points: "+8", "−4", "0". */
export function points(x: number): string {
  const p = Math.round(x * 100);
  return `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p)}`;
}

/** The result in one plain sentence. "Can't tell" is a real outcome, and it says how big a gain would have shown. */
export function comparisonVerdict(c: WritingComparison): { label: string; tone: "ok" | "danger" | "muted"; detail: string } {
  const range = `${c.b} scored ${percent(c.meanB)} against ${percent(c.meanA)} for ${c.a} (${points(c.difference)} points, likely between ${points(c.low)} and ${points(c.high)}).`;
  if (c.outcome === "better") return { label: `${c.b} is better`, tone: "ok", detail: range };
  if (c.outcome === "worse") return { label: `${c.b} is worse`, tone: "danger", detail: range };
  const why =
    c.detectable === null
      ? `${c.cases} test${c.cases === 1 ? " is" : "s are"} too few for a verdict: use at least 6.`
      : `This run could only show a difference of about ${Math.max(1, Math.round(c.detectable * 100))} points or more. Add tests to see smaller ones.`;
  return { label: "Can't tell them apart", tone: "muted", detail: `${range} ${why}` };
}

/** Banned phrases, separated by commas or new lines, duplicates removed (case-insensitive). */
export function parsePhrases(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of text.split(/[,\n]/).map((x) => x.trim())) {
    if (p.length < 2 || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    out.push(p);
  }
  return out.slice(0, 30);
}

export interface CaseDraft {
  readonly title: string;
  readonly task: WritingTask;
  readonly instructions: string;
  readonly material: string;
  readonly checklist: string;
  /** One fact per line that a good answer must contain. */
  readonly facts: string;
  /** The material doesn't answer the question: the answer has to say so. */
  readonly unanswerable: boolean;
  readonly bannedPhrases: string;
}

export const EMPTY_CASE_DRAFT: CaseDraft = { title: "", task: "email_reply", instructions: "", material: "", checklist: "", facts: "", unanswerable: false, bannedPhrases: "" };

export function draftFromCase(c: WritingCase): CaseDraft {
  return { title: c.title, task: c.task, instructions: c.instructions, material: c.material, checklist: c.checklist.join("\n"), facts: c.facts.join("\n"), unanswerable: c.unanswerable, bannedPhrases: c.bannedPhrases.join(", ") };
}

/** The request body, or the first thing missing in plain words. */
export function caseBodyFromDraft(d: CaseDraft): { body: WritingCaseBody } | { problem: string } {
  const checklist = parseChecklist(d.checklist);
  const facts = parseFacts(d.facts);
  if (!d.title.trim()) return { problem: "Give the case a title." };
  if (!d.instructions.trim()) return { problem: "Write what the model should do." };
  if (checklist.length + facts.length === 0 && !d.unanswerable) return { problem: "Add at least one checklist item or fact: something a good answer does or says." };
  // The server's limits (core WritingCaseBody), said here so the problem shows beside Save instead of after a request.
  if (d.title.trim().length > 200) return { problem: "Keep the title under 200 characters." };
  if (d.instructions.trim().length > 4_000) return { problem: "Keep what the model should do under 4,000 characters." };
  if (d.material.length > 60_000) return { problem: "The material is longer than 60,000 characters. Keep the part the answer needs." };
  const longItem = checklist.findIndex((c) => c.length > 300);
  if (longItem >= 0) return { problem: `Checklist item ${longItem + 1} is longer than 300 characters. Split it into shorter checks.` };
  const bannedPhrases = parsePhrases(d.bannedPhrases);
  if (bannedPhrases.some((p) => p.length > 80)) return { problem: "A phrase to avoid is longer than 80 characters. Shorten it." };
  return { body: { title: d.title.trim(), task: d.task, instructions: d.instructions.trim(), material: d.material, checklist, facts: d.unanswerable ? [] : facts, unanswerable: d.unanswerable, bannedPhrases } };
}

export const percent = (x: number | null): string => (x === null ? "–" : `${Math.round(x * 100)}%`);

/** Results grouped by task, in the order tasks are listed, best checklist score first within a task. */
export function statsByTask(stats: readonly ModelTaskStats[]): { task: WritingTask; label: string; rows: ModelTaskStats[] }[] {
  const order = Object.keys(WRITING_TASK_LABELS) as WritingTask[];
  return order
    .map((task) => ({
      task,
      label: WRITING_TASK_LABELS[task],
      rows: stats.filter((s) => s.task === task).sort((a, b) => (b.meanScore ?? -1) - (a.meanScore ?? -1) || b.wins - a.wins || a.model.localeCompare(b.model)),
    }))
    .filter((g) => g.rows.length > 0);
}

/** "3–1–0" wins, losses, ties, or a dash before any comparison. */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 wins · 1 loss · 0 ties", or a dash before any comparison. */
export const record = (s: ModelTaskStats): string =>
  s.wins + s.losses + s.ties === 0 ? "–" : [count(s.wins, "win", "wins"), count(s.losses, "loss", "losses"), count(s.ties, "tie", "ties")].join(" · ");

/** How far the grading model can be trusted, from the user's own choices. */
export function judgeTrust(summary: WritingSummary): string {
  const { agreed, compared } = summary.judgeAgreement;
  if (compared === 0) {
    return summary.comparisons === 0
      ? "Pick the better answer a few times (models hidden): your choices show how far the grading model's scores can be trusted."
      : "None of your picks so far separated the grading model's scores, so how well it agrees with you isn't known yet.";
  }
  const share = agreed / compared;
  const verdict = compared < 5 ? "too few comparisons to tell yet" : share >= 0.8 ? "its scores are a good guide" : share >= 0.6 ? "use its scores with care" : "rely on your own comparisons, not its scores";
  return `The grading model agreed with your pick in ${agreed} of ${compared} comparisons (${percent(share)}): ${verdict}.`;
}
