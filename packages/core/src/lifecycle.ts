/**
 * Explicit state machines for delegated work (research 4.4).
 * Transitions are data; `transition` rejects anything not in the table.
 */
export const TASK_TRANSITIONS = {
  draft: ["planning", "cancelled"],
  planning: ["awaiting_plan_approval", "failed", "cancelled"],
  awaiting_plan_approval: ["running", "planning", "cancelled"],
  running: ["awaiting_tool_approval", "verifying", "failed", "cancelled"],
  awaiting_tool_approval: ["running", "failed", "cancelled"],
  /** With parallel steps, one can ask for approval while another is being checked. */
  verifying: ["done", "running", "awaiting_tool_approval", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
} as const satisfies Record<string, readonly string[]>;

export type TaskState = keyof typeof TASK_TRANSITIONS;

export const SUBTASK_TRANSITIONS = {
  queued: ["running", "deferred", "cancelled"],
  running: ["blocked_on_approval", "succeeded", "failed", "deferred", "cancelled", "timed_out"],
  blocked_on_approval: ["running", "failed", "cancelled", "timed_out"],
  /** Handed to the escalation model (Gear Train), or waiting on a step that was. */
  deferred: ["running", "failed", "cancelled"],
  succeeded: [],
  failed: [],
  cancelled: [],
  timed_out: [],
} as const satisfies Record<string, readonly string[]>;

export type SubtaskState = keyof typeof SUBTASK_TRANSITIONS;

export type TransitionResult<S extends string> =
  | { readonly ok: true; readonly state: S }
  | { readonly ok: false; readonly from: S; readonly to: S; readonly reason: string };

function makeTransition<S extends string>(table: Record<S, readonly S[]>) {
  return (from: S, to: S): TransitionResult<S> => {
    const allowed = table[from];
    return allowed.includes(to)
      ? { ok: true, state: to }
      : { ok: false, from, to, reason: `Illegal transition ${from} -> ${to}` };
  };
}

export const transitionTask = makeTransition<TaskState>(TASK_TRANSITIONS);
export const transitionSubtask = makeTransition<SubtaskState>(SUBTASK_TRANSITIONS);

export function isTerminalTask(state: TaskState): boolean {
  return TASK_TRANSITIONS[state].length === 0;
}

export function isTerminalSubtask(state: SubtaskState): boolean {
  return SUBTASK_TRANSITIONS[state].length === 0;
}

export function assertNever(value: never): never {
  throw new Error(`Unhandled variant: ${JSON.stringify(value)}`);
}
