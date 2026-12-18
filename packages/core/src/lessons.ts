import { z } from "zod";

/**
 * Lessons from the user's edits (ADR-0025): a draft the model wrote and the text the user approved instead. The two
 * most similar ones are shown to the model with the next draft of the same kind. Only the user's own action creates
 * one, nothing is inferred from them, and all of them can be read and deleted.
 */
export const LessonKind = z.enum(["email_reply", "email_new", "edit"]);
export type LessonKind = z.infer<typeof LessonKind>;

export const MAX_LESSON_CHARS = 4_000;

export const Lesson = z.strictObject({
  id: z.string().uuid(),
  kind: LessonKind,
  /** Who or what it was for: a recipient's domain, or the editing instruction. */
  audience: z.string(),
  topic: z.string(),
  draft: z.string(),
  approved: z.string(),
  /** Share of words changed, 0 to 1. */
  changed: z.number().min(0).max(1),
  createdAt: z.string(),
});
export type Lesson = z.infer<typeof Lesson>;

export const LessonMonth = z.strictObject({
  month: z.string(),
  kind: LessonKind,
  approvals: z.number().int().positive(),
  /** Average share of words the user changed, over every approval of that month, unchanged ones included. */
  meanChanged: z.number().min(0).max(1),
});
export type LessonMonth = z.infer<typeof LessonMonth>;

export const LessonsReply = z.strictObject({ lessons: z.array(Lesson), months: z.array(LessonMonth) });
export type LessonsReply = z.infer<typeof LessonsReply>;

/** Sent only when the user ticks "Remember these changes" in the editor. */
export const AddEditLessonBody = z.strictObject({
  instruction: z.string().trim().min(3).max(1_000),
  draft: z.string().trim().min(1).max(MAX_LESSON_CHARS),
  approved: z.string().trim().min(1).max(MAX_LESSON_CHARS),
});
export type AddEditLessonBody = z.infer<typeof AddEditLessonBody>;

const MAX_WORDS = 1_500;

/** Word-level edit distance as a share of the longer text: 0 for unchanged, 1 for completely rewritten. */
export function shareChanged(before: string, after: string): number {
  const a = before.split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  const b = after.split(/\s+/).filter(Boolean).slice(0, MAX_WORDS);
  if (a.length === 0 && b.length === 0) return 0;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]! / Math.max(a.length, b.length);
}
