import { describe, expect, it } from "vitest";
import type { TaskState } from "@co/core";
import { openStore } from "../src/store.ts";
import { openTaskStore } from "../src/task-store.ts";

describe("task store crash recovery", () => {
  it("fails interrupted runs, denies their open approvals, and leaves finished or reviewable runs alone", () => {
    const store = openStore(":memory:");
    const tasks = openTaskStore(store.database);
    const ws = tasks.createWorkspace({ name: "w", path: "C:\\w", readOnly: false });
    const make = (state: TaskState) => {
      const t = tasks.createTask({ goal: state, workspaceId: ws.id, provider: "ollama", model: "m" });
      tasks.updateTask(t.id, { state });
      const [sub] = tasks.replaceSubtasks(t.id, [{ goal: "g", tools: [], check: { kind: "none" } }]);
      return { task: t, sub: sub! };
    };
    const running = make("running");
    tasks.updateSubtask(running.sub.id, { state: "running" });
    const gated = make("awaiting_tool_approval");
    tasks.updateSubtask(gated.sub.id, { state: "blocked_on_approval" });
    const call = tasks.insertToolCall({ taskId: gated.task.id, subtaskId: gated.sub.id, name: "fs_write", args: {}, mutating: true, status: "pending_approval", preview: { kind: "none" } });
    const reviewing = make("awaiting_plan_approval");
    const done = make("done");

    expect(tasks.recoverInterrupted()).toBe(2);
    expect(tasks.getTask(running.task.id)).toMatchObject({ state: "failed", error: expect.stringMatching(/Interrupted/) });
    expect(tasks.getTask(gated.task.id)?.state).toBe("failed");
    expect(tasks.getToolCall(call.id)).toMatchObject({ status: "denied", denyReason: expect.stringMatching(/Interrupted/) });
    expect(tasks.listSubtasks(running.task.id)[0]?.state).toBe("failed");
    expect(tasks.getTask(reviewing.task.id)?.state).toBe("awaiting_plan_approval");
    expect(tasks.getTask(done.task.id)?.state).toBe("done");
    expect(tasks.countPendingApprovals()).toBe(1); // the plan still waiting for review
    store.close();
  });
});

describe("mail left open", () => {
  it("goes to the review unless the folder is sensitive or Gmail may already have it", () => {
    const store = openStore(":memory:");
    const tasks = openTaskStore(store.database);
    const open = (sensitive: boolean, status: "pending_approval" | "running", decidedAt: string | null) => {
      const ws = tasks.createWorkspace({ name: "w", path: `C:\\${sensitive}-${status}-${decidedAt}`, readOnly: false, sensitive });
      const t = tasks.createTask({ goal: "g", workspaceId: ws.id, provider: "ollama", model: "m" });
      const [sub] = tasks.replaceSubtasks(t.id, [{ goal: "g", tools: [], check: { kind: "none" } }]);
      const call = tasks.insertToolCall({ taskId: t.id, subtaskId: sub!.id, name: "gmail_draft", args: {}, mutating: true, status, preview: { kind: "none" } });
      if (decidedAt) tasks.updateToolCall(call.id, { decidedAt });
      return () => tasks.getToolCall(call.id)?.status;
    };
    const waiting = open(false, "pending_approval", null);
    const fromReview = open(false, "running", null);
    const sending = open(false, "running", "2026-12-24T08:00:00.000Z");
    const sensitive = open(true, "pending_approval", null);
    tasks.recoverInterrupted();
    expect([waiting(), fromReview(), sending(), sensitive()]).toEqual(["set_aside", "set_aside", "denied", "denied"]);
    store.close();
  });
});
