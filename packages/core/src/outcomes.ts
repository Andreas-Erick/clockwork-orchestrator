import { z } from "zod";

/** What came of the work, per week, counted from what is stored anyway. No score and no "time saved". */
export const OUTCOME_WEEKS = 4;

const count = z.number().int().nonnegative();
export const OutcomeWeek = z.strictObject({
  /** The week covers seven days from here (exclusive end). */
  from: z.string(),
  tasksFinished: count,
  tasksFailed: count,
  tasksStopped: count,
  /** Scheduled starts within two minutes of their time, later ones (the PC was off or asleep), and ones that didn't start. */
  startedOnTime: count,
  startedLate: count,
  skipped: count,
  draftsKept: count,
  draftsEdited: count,
  draftsRefused: count,
  labelsKept: count,
  labelsEdited: count,
  labelsRefused: count,
  chats: count,
});
export type OutcomeWeek = z.infer<typeof OutcomeWeek>;

export const OutcomesReply = z.strictObject({
  /** Newest week first. */
  weeks: z.array(OutcomeWeek),
  /** Median minutes from opening a finished run to the last decision about it; null until there is one. */
  reviewMinutes: z.number().nonnegative().nullable(),
  reviewedRuns: count,
});
export type OutcomesReply = z.infer<typeof OutcomesReply>;
