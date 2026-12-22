import type { DatabaseSync } from "node:sqlite";
import { AppError, TaskId, emailsOf, outsideContentBefore, type BackgroundStatus, type OutcomesReply, type OutsideContent } from "@co/core";
import { SECURITY_HEADERS, parseOrThrow, sendJson, type Route } from "./http.ts";
import { backgroundStatus } from "./notices.ts";
import { readOutcomes } from "./outcomes.ts";
import type { ScheduleStore } from "./schedule-store.ts";
import type { TaskStore } from "./task-store.ts";

/** What scheduled runs set aside (ADR-0030), what came of the work, and what the desktop shell asks before closing. */
export function buildReviewRoutes(deps: { tasks: TaskStore; schedules: ScheduleStore; db: DatabaseSync; now: () => Date }): Route[] {
  const { tasks } = deps;

  function runs() {
    const waiting = Map.groupBy(tasks.listSetAside(), (c) => c.taskId);
    return [...waiting]
      .flatMap(([id, items]) => {
        const task = tasks.getTask(id);
        if (!task) return [];
        const calls = tasks.listToolCalls(id);
        const outside: Record<string, OutsideContent> = {};
        for (const item of items) {
          const seen = outsideContentBefore(calls, item.id);
          if (seen) outside[item.id] = seen;
        }
        return [
          {
            task: { id: task.id, goal: task.goal, state: task.state, updatedAt: task.updatedAt, toReview: items.length },
            error: task.error,
            items,
            emails: tasks.listRunEmails(id),
            handled: [...new Set(calls.filter((c) => c.preview.kind === "email_labels" || c.preview.kind === "email_draft").flatMap(emailsOf))],
            outside,
          },
        ];
      })
      .sort((a, b) => b.task.updatedAt.localeCompare(a.task.updatedAt));
  }

  return [
    { method: "GET", pattern: /^\/api\/review$/, handler: async ({ res }) => sendJson(res, 200, { runs: runs() }) },
    {
      method: "POST",
      pattern: /^\/api\/tasks\/([0-9a-fA-F-]{36})\/opened$/,
      handler: async ({ res, params }) => {
        const id = parseOrThrow(TaskId, params[0]);
        if (!tasks.getTask(id)) throw new AppError("not_found", "That run doesn't exist.");
        tasks.markOpened(id);
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    { method: "GET", pattern: /^\/api\/outcomes$/, handler: async ({ res }) => sendJson(res, 200, readOutcomes(deps.db, deps.now()) satisfies OutcomesReply) },
    { method: "GET", pattern: /^\/api\/background$/, handler: async ({ res }) => sendJson(res, 200, backgroundStatus(tasks, deps.schedules, deps.now()) satisfies BackgroundStatus) },
  ];
}
