import { WRITING_TASK_LABELS, type ModelTaskStats, type WritingCase, type WritingCaseBody, type WritingSummary, type WritingTask } from "@co/core";

/** One checklist item per line; blank lines and list bullets are dropped; at most 12. */
export function parseChecklist(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim())
    .filter((l) => l.length >= 3)
    .slice(0, 12);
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
  readonly bannedPhrases: string;
}

export const EMPTY_CASE_DRAFT: CaseDraft = { title: "", task: "email_reply", instructions: "", material: "", checklist: "", bannedPhrases: "" };

export function draftFromCase(c: WritingCase): CaseDraft {
  return { title: c.title, task: c.task, instructions: c.instructions, material: c.material, checklist: c.checklist.join("\n"), bannedPhrases: c.bannedPhrases.join(", ") };
}

/** The request body, or the first thing missing in plain words. */
export function caseBodyFromDraft(d: CaseDraft): { body: WritingCaseBody } | { problem: string } {
  const checklist = parseChecklist(d.checklist);
  if (!d.title.trim()) return { problem: "Give the case a title." };
  if (!d.instructions.trim()) return { problem: "Write what the model should do." };
  if (checklist.length === 0) return { problem: "Add at least one checklist item: something a good answer does." };
  return { body: { title: d.title.trim(), task: d.task, instructions: d.instructions.trim(), material: d.material, checklist, bannedPhrases: parsePhrases(d.bannedPhrases) } };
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
