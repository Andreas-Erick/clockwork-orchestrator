import { z } from "zod";
import { ModelRoles, TaskId, WorkspaceId } from "./delegation.ts";
import { ProviderId } from "./schemas.ts";

/**
 * Scheduled tasks (ADR-0016): a task goal that starts on its own at a set local time on chosen weekdays,
 * for example "triage my inbox and draft replies" every weekday at 08:00. Runs happen only while the app runs;
 * a run missed while it was closed starts once when it opens, if that was in the last CATCH_UP_HOURS.
 */
export const ScheduleId = z.string().uuid().brand<"ScheduleId">();
export type ScheduleId = z.infer<typeof ScheduleId>;

/** 24-hour local time, "HH:MM". */
export const ScheduleTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:00");
/** 0 = Sunday … 6 = Saturday, as Date.getDay() counts them. */
export const ScheduleDays = z
  .array(z.number().int().min(0).max(6))
  .min(1, "Pick at least one day")
  .max(7)
  .transform((days) => [...new Set(days)].sort((a, b) => a - b));

export const CATCH_UP_HOURS = 12;
/** From this many unopened results in a row, the schedule asks whether it is still wanted. */
export const UNOPENED_BEFORE_ASKING = 5;

export const Schedule = z.strictObject({
  id: ScheduleId,
  goal: z.string(),
  workspaceId: WorkspaceId,
  provider: ProviderId,
  model: z.string(),
  roles: ModelRoles.nullable(),
  webResearch: z.boolean(),
  time: ScheduleTime,
  days: z.array(z.number().int().min(0).max(6)),
  /** Start the plan without waiting for the user. Every change, send or web call still stops at the Approval Gate. */
  startWithoutAsking: z.boolean(),
  enabled: z.boolean(),
  /** The occurrence that last started (or was skipped), so it never starts twice. */
  lastRunAt: z.string().nullable(),
  lastTaskId: TaskId.nullable(),
  /** Why the last occurrence didn't start a run, when it didn't. */
  lastSkip: z.string().nullable(),
  /** How many of its newest finished runs in a row the user never opened. */
  unopened: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
});
export type Schedule = z.infer<typeof Schedule>;

export const CreateScheduleBody = z.strictObject({
  goal: z.string().trim().min(3, "Describe the task in a few words").max(4000),
  workspaceId: WorkspaceId,
  provider: ProviderId,
  model: z.string().min(1).max(200),
  roles: ModelRoles.optional(),
  webResearch: z.boolean().optional(),
  time: ScheduleTime,
  days: ScheduleDays,
  startWithoutAsking: z.boolean().optional(),
});
export type CreateScheduleBody = z.infer<typeof CreateScheduleBody>;

export const UpdateScheduleBody = z
  .strictObject({
    goal: z.string().trim().min(3).max(4000).optional(),
    time: ScheduleTime.optional(),
    days: ScheduleDays.optional(),
    startWithoutAsking: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, "Nothing to change");
export type UpdateScheduleBody = z.infer<typeof UpdateScheduleBody>;

/** The occurrence of `time` on `day`'s date, in local time. */
function at(day: Date, time: string): Date {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0);
}

/** The latest occurrence at or before `now` (looking back a week), or null. */
export function latestOccurrence(s: Pick<Schedule, "time" | "days">, now: Date): Date | null {
  for (let back = 0; back <= 7; back++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    if (!s.days.includes(day.getDay())) continue;
    const occ = at(day, s.time);
    if (occ.getTime() <= now.getTime()) return occ;
  }
  return null;
}

/** The next occurrence strictly after `now`, or null when no day is picked. */
export function nextOccurrence(s: Pick<Schedule, "time" | "days">, now: Date): Date | null {
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + ahead);
    if (!s.days.includes(day.getDay())) continue;
    const occ = at(day, s.time);
    if (occ.getTime() > now.getTime()) return occ;
  }
  return null;
}

/**
 * The occurrence that should start now, or null. It must be newer than the last one handled (or than the
 * schedule itself, so creating a schedule at 09:00 for 08:00 doesn't fire at once) and at most
 * CATCH_UP_HOURS old, so opening the app on Monday doesn't run Saturday's task.
 */
export function dueOccurrence(s: Pick<Schedule, "time" | "days" | "enabled" | "lastRunAt" | "createdAt">, now: Date): Date | null {
  if (!s.enabled) return null;
  const occ = latestOccurrence(s, now);
  if (!occ) return null;
  // A time more than a day ahead was written while the PC's clock was wrong; it would silence the schedule until then.
  const past = (iso: string | null) => ((t) => (t > now.getTime() + 24 * 3_600_000 ? 0 : t))(iso ? Date.parse(iso) : 0);
  const handled = Math.max(past(s.createdAt), past(s.lastRunAt));
  if (occ.getTime() <= handled) return null;
  if (now.getTime() - occ.getTime() > CATCH_UP_HOURS * 3_600_000) return null;
  return occ;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** "Every day at 08:00", "Weekdays at 08:00", "Mon, Wed at 18:30". */
export function describeSchedule(s: Pick<Schedule, "time" | "days">): string {
  const sorted = [...new Set(s.days)].sort((a, b) => a - b);
  const key = sorted.join(",");
  const when = key === "0,1,2,3,4,5,6" ? "Every day" : key === "1,2,3,4,5" ? "Weekdays" : key === "0,6" ? "Weekends" : sorted.map((d) => DAY_NAMES[d]).join(", ");
  return `${when} at ${s.time}`;
}
