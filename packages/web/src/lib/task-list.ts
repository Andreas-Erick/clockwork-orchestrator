import type { TaskState, TaskSummary } from "@co/core";

export const TASK_ICON: Readonly<Record<TaskState, string>> = {
  draft: "○",
  planning: "●",
  awaiting_plan_approval: "◇",
  running: "●",
  awaiting_tool_approval: "⚑",
  verifying: "●",
  done: "✓",
  failed: "✕",
  cancelled: "–",
};

export const TASK_STATE_LABEL: Readonly<Record<TaskState, string>> = {
  draft: "draft",
  planning: "planning",
  awaiting_plan_approval: "plan ready for you",
  running: "working",
  awaiting_tool_approval: "needs your OK",
  verifying: "checking its work",
  done: "done",
  failed: "failed",
  cancelled: "stopped",
};

/** Tasks that stand still until the user answers: a plan to approve, or a change to allow. */
export function waitingTasks(runs: readonly TaskSummary[]): TaskSummary[] {
  return runs.filter((r) => r.state === "awaiting_plan_approval" || r.state === "awaiting_tool_approval");
}

/** The state in words; a finished run with email changes for the user says so instead of "done". */
export const taskLine = (r: TaskSummary): string => (r.toReview ? `${r.toReview} to review` : TASK_STATE_LABEL[r.state]);

/** What needs the user first, then what is running, then the rest; newest first within each. */
export function sortTasks(runs: readonly TaskSummary[]): TaskSummary[] {
  const rank = ({ state: s, toReview }: TaskSummary) => (toReview || s === "awaiting_plan_approval" || s === "awaiting_tool_approval" ? 0 : s === "done" || s === "failed" || s === "cancelled" ? 2 : 1);
  return [...runs].sort((a, b) => rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}
