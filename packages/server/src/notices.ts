import { nextOccurrence, type BackgroundStatus, type Notice, type TaskId, type ToolCallRecord } from "@co/core";
import type { ScheduleStore } from "./schedule-store.ts";
import type { TaskStore } from "./task-store.ts";

/** A run started by hand that took less than this is still on the user's screen; its end needs no notice. */
const LONG_RUN_MS = 60_000;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** "3 drafts and 2 label changes". Counts only: a notice can show on a locked screen, so no senders or subjects. */
export function waitingInWords(calls: readonly Pick<ToolCallRecord, "name">[]): string {
  const drafts = calls.filter((c) => c.name === "gmail_draft").length;
  const labels = calls.length - drafts;
  return [drafts ? plural(drafts, "draft") : "", labels ? plural(labels, "label change") : ""].filter(Boolean).join(" and ");
}

export interface Notices {
  /** A run ended by itself. One the user stopped is no news to them. */
  ended(taskId: TaskId, durationMs: number): void;
  /** A run stands still until the user answers. */
  needsUser(taskId: TaskId): void;
}

export function createNotices(deps: { tasks: TaskStore; send: (n: Notice) => void }): Notices {
  const quoted = (goal: string) => `“${goal.replace(/\s+/g, " ").slice(0, 80)}${goal.length > 80 ? "…" : ""}”`;
  return {
    ended(taskId, durationMs) {
      const task = deps.tasks.getTask(taskId);
      if (!task || (!task.reviewLater && durationMs < LONG_RUN_MS)) return;
      const waiting = deps.tasks.listSetAside(taskId);
      const review = waiting.length ? ` ${waitingInWords(waiting)} to review.` : "";
      if (task.state === "failed") deps.send({ taskId, title: "A task failed", body: `${quoted(task.goal)} stopped before it was done.${review} Open it to see why.` });
      else if (task.state === "done") deps.send({ taskId, title: waiting.length ? "Ready for your review" : "A task is done", body: `${quoted(task.goal)}${review || " finished."}` });
    },
    needsUser(taskId) {
      const task = deps.tasks.getTask(taskId);
      if (task) deps.send({ taskId, title: "A task needs your OK", body: quoted(task.goal) });
    },
  };
}

export function backgroundStatus(tasks: TaskStore, schedules: ScheduleStore, now: Date): BackgroundStatus {
  const on = schedules.list().filter((s) => s.enabled);
  const next = on.map((s) => nextOccurrence(s, now)?.toISOString()).filter((x) => x !== undefined).sort()[0];
  return {
    schedulesOn: on.length,
    nextRunAt: next ?? null,
    activeGoals: tasks.activeGoals(),
    toReview: tasks.countSetAside(),
    lastSkip: on.filter((s) => s.lastSkip).sort((a, b) => (b.lastRunAt ?? "").localeCompare(a.lastRunAt ?? ""))[0]?.lastSkip ?? null,
  };
}
