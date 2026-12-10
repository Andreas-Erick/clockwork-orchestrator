import { describe, expect, it } from "vitest";
import { SUBTASK_TRANSITIONS, TASK_TRANSITIONS, isTerminalTask, transitionSubtask, transitionTask, type TaskState } from "../src/lifecycle.ts";

describe("task lifecycle", () => {
  it("allows the happy path", () => {
    const path: TaskState[] = ["draft", "planning", "awaiting_plan_approval", "running", "awaiting_tool_approval", "running", "verifying", "done"];
    for (let i = 1; i < path.length; i++) {
      expect(transitionTask(path[i - 1]!, path[i]!)).toEqual({ ok: true, state: path[i] });
    }
  });

  it("rejects leaving a terminal state", () => {
    for (const terminal of ["done", "failed", "cancelled"] as const) {
      expect(isTerminalTask(terminal)).toBe(true);
      expect(transitionTask(terminal, "running").ok).toBe(false);
    }
  });

  it("holds invariants under seeded random transitions", () => {
    let seed = 1337;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const states = Object.keys(TASK_TRANSITIONS) as TaskState[];
    let state: TaskState = "draft";
    for (let i = 0; i < 1000; i++) {
      const to = states[Math.floor(rand() * states.length)]!;
      const result = transitionTask(state, to);
      const allowed = (TASK_TRANSITIONS[state] as readonly string[]).includes(to);
      expect(result.ok, `seed 1337 step ${i}: ${state} -> ${to}`).toBe(allowed);
      if (result.ok) state = result.state;
      if (isTerminalTask(state)) state = "draft";
    }
  });

  it("every subtask target state is itself a known state", () => {
    const known = new Set(Object.keys(SUBTASK_TRANSITIONS));
    for (const targets of Object.values(SUBTASK_TRANSITIONS)) for (const t of targets) expect(known.has(t)).toBe(true);
    expect(transitionSubtask("queued", "succeeded").ok).toBe(false);
  });
});

describe("approval gates can't be skipped", () => {
  // Pinned independently of TASK_TRANSITIONS: the random walk above derives its oracle from that table,
  // so adding an edge there would otherwise go unnoticed.
  it.each([
    ["draft", "running"],
    ["planning", "running"],
    ["awaiting_plan_approval", "done"],
    ["awaiting_plan_approval", "verifying"],
    ["awaiting_tool_approval", "verifying"],
    ["awaiting_tool_approval", "done"],
    ["running", "done"],
  ] as const)("forbids %s -> %s", (from, to) => {
    expect(transitionTask(from, to).ok).toBe(false);
  });

  it("a subtask blocked on approval can't succeed without running again", () => {
    expect(transitionSubtask("blocked_on_approval", "succeeded").ok).toBe(false);
    expect(transitionSubtask("queued", "succeeded").ok).toBe(false);
  });
});
