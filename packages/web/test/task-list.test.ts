import { describe, expect, it } from "vitest";
import type { TaskState, TaskSummary } from "@co/core";
import { sortTasks, taskLine, waitingTasks } from "../src/lib/task-list.ts";

const task = (id: string, state: TaskState, minute = 0): TaskSummary => ({ id: id as TaskSummary["id"], goal: id, state, updatedAt: new Date(Date.UTC(2026, 11, 22, 8, minute)).toISOString() });
const ids = (list: readonly TaskSummary[]) => list.map((t) => t.id);

describe("tasks waiting for the user", () => {
  it("are plans to approve as well as changes to allow", () => {
    expect(ids(waitingTasks([task("a", "running"), task("b", "awaiting_plan_approval"), task("c", "awaiting_tool_approval"), task("d", "done")]))).toEqual(["b", "c"]);
  });

  it("a finished run with email changes to review comes first and says so", () => {
    const review = { ...task("review", "done", 1), toReview: 3 };
    expect(ids(sortTasks([task("new", "done", 9), task("busy", "running", 5), review]))).toEqual(["review", "busy", "new"]);
    expect([taskLine(review), taskLine(task("new", "done"))]).toEqual(["3 to review", "done"]);
  });
});

describe("the task list", () => {
  it("puts what needs the user first, then what is running, then the newest finished", () => {
    const list = [task("old", "done", 1), task("new", "failed", 9), task("busy", "running", 2), task("asks", "awaiting_plan_approval", 0)];
    expect(ids(sortTasks(list))).toEqual(["asks", "busy", "new", "old"]);
    expect(ids(list)).toEqual(["old", "new", "busy", "asks"]); // the input isn't reordered
  });
});
