import { MAX_LESSON_CHARS, applyEdits, type LessonKind, type LessonMonth, type SuggestedEdit } from "@co/core";

export const LESSON_KIND_LABELS: Readonly<Record<LessonKind, string>> = { email_reply: "Email reply", email_new: "New email", edit: "Edited text" };

/** The paragraphs the accepted edits touch, before and after: enough to learn from, without storing the whole text. */
export function changedParagraphs(text: string, accepted: readonly SuggestedEdit[]): { draft: string; approved: string } | null {
  const before: string[] = [];
  const after: string[] = [];
  let start = 0;
  let size = 0;
  for (const paragraph of text.split(/(\n\s*\n)/)) {
    const end = start + paragraph.length;
    const inside = accepted.filter((e) => e.start >= start && e.end <= end);
    if (inside.length > 0) {
      const changed = applyEdits(paragraph, inside.map((e) => ({ ...e, start: e.start - start, end: e.end - start })));
      size += Math.max(paragraph.length, changed.length) + 2;
      if (size > MAX_LESSON_CHARS) break;
      before.push(paragraph.trim());
      after.push(changed.trim());
    }
    start = end;
  }
  const draft = before.join("\n\n").trim();
  const approved = after.join("\n\n").trim();
  return draft && approved && draft !== approved ? { draft, approved } : null;
}

/** "December 2026 · Email reply: you changed 18% of the words on average, over 12 drafts". */
export function monthLine(m: LessonMonth): string {
  const month = new Date(`${m.month}-15T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  return `${month} · ${LESSON_KIND_LABELS[m.kind]}: you changed ${Math.round(m.meanChanged * 100)}% of the words on average, over ${m.approvals} ${m.kind === "edit" ? "text" : "draft"}${m.approvals === 1 ? "" : "s"}`;
}
