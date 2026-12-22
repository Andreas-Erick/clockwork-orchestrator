import { z } from "zod";
import { TaskId, TaskSummary, ToolCallRecord, type ToolPreview } from "./delegation.ts";

/**
 * Reviewing a scheduled run once, after it finished (ADR-0030). The run sets its label changes and drafts aside
 * instead of standing still at each one; nothing reaches the mailbox until the user approves it here.
 */

/** Tools whose calls can be set aside: nothing later in a run depends on their result. */
export const REVIEW_LATER_TOOLS: ReadonlySet<string> = new Set(["gmail_label", "gmail_draft"]);

/** An email the run saw, so the ones it left alone can be listed: a missed email is the costly mistake. */
export const RunEmail = z.strictObject({
  account: z.string(),
  id: z.string(),
  from: z.string(),
  subject: z.string(),
  /** UTC, "YYYY-MM-DD HH:MM". */
  date: z.string(),
});
export type RunEmail = z.infer<typeof RunEmail>;

/** OutsideContent as it travels over the API. */
export const OutsideContentPayload = z.strictObject({
  emails: z.array(z.strictObject({ from: z.string(), subject: z.string() })),
  mailSearches: z.number().int().nonnegative(),
  pages: z.array(z.string()),
  webSearches: z.number().int().nonnegative(),
  mcpTools: z.array(z.string()),
});

export const ReviewRun = z.strictObject({
  task: TaskSummary,
  /** Why the run stopped early, when it did. What it had set aside is still here. */
  error: z.string().nullable(),
  /** Still waiting for the user, oldest first. */
  items: z.array(ToolCallRecord),
  emails: z.array(RunEmail),
  /** Emails the run proposed something for, whether or not the user has decided yet. */
  handled: z.array(z.string()),
  /** What other people wrote that the run read before each item, by item id. */
  outside: z.record(z.string(), OutsideContentPayload),
});
export type ReviewRun = z.infer<typeof ReviewRun>;
export const ReviewReply = z.strictObject({ runs: z.array(ReviewRun) });

/** The emails a proposal is about: the ones it labels, or the one it answers. */
export function emailsOf(call: Pick<ToolCallRecord, "args" | "preview">): string[] {
  if (call.preview.kind === "email_labels") return call.preview.messages.map((m) => m.id);
  const replyTo = call.args["replyTo"];
  return typeof replyTo === "string" ? [replyTo] : [];
}

/** What changed since the user read a proposal, in words; null when it still stands as they saw it. */
export function changedSinceRead(read: ToolPreview, now: ToolPreview): string | null {
  if (read.kind === "email_draft" && now.kind === "email_draft" && now.newer && now.newer.id !== read.newer?.id) {
    return `A newer message arrived in this conversation (from ${now.newer.from}). Look at it before you save this reply.`;
  }
  return null;
}

/** One line in Windows' notification area, sent when a run ends or stands still. Never names senders or subjects. */
export interface Notice {
  readonly title: string;
  readonly body: string;
  readonly taskId: TaskId;
}
export const NoticeMessage = z.object({ type: z.literal("notice"), title: z.string().min(1).max(120), body: z.string().max(400), taskId: TaskId });

/** What the desktop shell needs to decide whether closing the window may stop the server. */
export const BackgroundStatus = z.strictObject({
  schedulesOn: z.number().int().nonnegative(),
  nextRunAt: z.string().nullable(),
  /** Runs that stopping the server would cut off. A plan waiting for approval survives, so it isn't one. */
  activeGoals: z.array(z.string()),
  toReview: z.number().int().nonnegative(),
  lastSkip: z.string().nullable(),
});
export type BackgroundStatus = z.infer<typeof BackgroundStatus>;
