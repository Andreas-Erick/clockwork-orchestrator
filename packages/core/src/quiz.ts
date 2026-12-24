import { z } from "zod";
import { ProviderId } from "./schemas.ts";

/**
 * Quizzes from a document (ADR-0033). The model writes the questions; code checks each against the document, shuffles
 * the choices, and decides when a question comes back. The user marks their own answers.
 */
/** A calendar day in the user's own time, YYYY-MM-DD. */
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), "Not a date");
export type Day = z.infer<typeof Day>;

export const QuizMark = z.enum(["knew", "partly", "missed"]);
export type QuizMark = z.infer<typeof QuizMark>;

export const QuizItem = z.strictObject({
  id: z.string().uuid(),
  deckId: z.string().uuid(),
  deckTitle: z.string(),
  question: z.string(),
  answer: z.string(),
  /** The document's own words that support the answer. */
  quote: z.string(),
  page: z.number().int().positive().nullable(),
  /** Wrong answers for choosing instead of typing; empty when the model gave none that hold up. */
  wrong: z.array(z.string()),
});
export type QuizItem = z.infer<typeof QuizItem>;

export const QuizDeck = z.strictObject({
  id: z.string().uuid(),
  title: z.string(),
  /** The day the user needs to know it by; nothing is scheduled after it. */
  until: Day.nullable(),
  createdAt: z.string(),
  questions: z.number().int().nonnegative(),
  due: z.number().int().nonnegative(),
  /** The next day a question comes back; null when none will. */
  nextDue: Day.nullable(),
});
export type QuizDeck = z.infer<typeof QuizDeck>;

export const QuizOverview = z.strictObject({
  decks: z.array(QuizDeck),
  /** Questions to repeat today, within the daily limit. */
  today: z.number().int().nonnegative(),
  /** Due as well, but kept for another day by the limit. */
  later: z.number().int().nonnegative(),
  /** Repeats after a week or more: the measure of whether this works. */
  afterAWeek: z.strictObject({ knew: z.number().int().nonnegative(), total: z.number().int().nonnegative() }),
});
export type QuizOverview = z.infer<typeof QuizOverview>;

export const QuizItemsReply = z.strictObject({ items: z.array(QuizItem) });

export const MakeQuizBody = z.strictObject({
  /** A document opened for this, or the one attached to a chat. */
  document: z.union([z.strictObject({ name: z.string().trim().min(1).max(200), content: z.string().min(1).max(800_000) }), z.strictObject({ conversationId: z.string().uuid() })]),
  provider: ProviderId,
  model: z.string().min(1).max(200),
  questions: z.number().int().min(3).max(20).default(8),
  until: Day.optional(),
});
export type MakeQuizBody = z.input<typeof MakeQuizBody>;

export const QuizReviewBody = z.strictObject({ mark: QuizMark });

export const QuizEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("progress"), made: z.number().int(), wanted: z.number().int() }),
  /** engineStopped: the model failed partway, and the questions made before that were kept. */
  z.strictObject({ type: z.literal("done"), deckId: z.string().uuid(), made: z.number().int(), wanted: z.number().int(), engineStopped: z.literal(true).optional() }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type QuizEvent = z.infer<typeof QuizEvent>;

/** Repeats a day at most, so a holiday doesn't end in a pile nobody starts on. */
export const REVIEWS_PER_DAY = 20;

/** Days until a question comes back, after 1, 2, 3… good answers in a row. */
const GAPS = [1, 3, 7, 14, 30, 60, 120] as const;

export function localDay(d: Date): Day {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(day: Day, days: number): Day {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function daysBetween(from: Day, to: Day): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * When a question comes back. A miss starts over tomorrow, a partly right answer keeps its gap, a right one gets the
 * next longer gap. Nothing is planned after the day the user needs it for; on that day itself it is finished.
 */
export function nextReview(stage: number, mark: QuizMark, today: Day, until: Day | null): { readonly stage: number; readonly dueOn: Day | null } {
  const next = mark === "missed" ? 0 : mark === "partly" ? stage : Math.min(stage + 1, GAPS.length);
  if (until !== null && today >= until) return { stage: next, dueOn: null };
  const due = addDays(today, GAPS[Math.max(0, next - 1)] ?? 1);
  return { stage: next, dueOn: until !== null && due > until ? until : due };
}
