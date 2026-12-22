import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { ModelRoles, Schedule, type CreateScheduleBody, type ScheduleId, type TaskId, type UpdateScheduleBody } from "@co/core";

type Row = Record<string, unknown>;

function rowToSchedule(r: Row): Schedule {
  const roles = r["roles_json"] ? ModelRoles.safeParse(JSON.parse(String(r["roles_json"]))) : null;
  const days = z.array(z.number().int().min(0).max(6)).safeParse(JSON.parse(String(r["days"] ?? "[]")));
  return Schedule.parse({
    id: r["id"],
    goal: r["goal"],
    workspaceId: r["workspace_id"],
    provider: r["provider"],
    model: r["model"],
    roles: roles?.success ? roles.data : null,
    webResearch: r["web_research"] === 1,
    time: r["time"],
    days: days.success ? days.data : [],
    startWithoutAsking: r["start_without_asking"] === 1,
    enabled: r["enabled"] === 1,
    lastRunAt: r["last_run_at"] ?? null,
    lastTaskId: r["last_task_id"] ?? null,
    lastSkip: r["last_skip"] ?? null,
    unopened: Number(r["unopened"] ?? 0),
    createdAt: r["created_at"],
  });
}

export interface ScheduleStore {
  list(): Schedule[];
  get(id: ScheduleId): Schedule | undefined;
  create(body: CreateScheduleBody): Schedule;
  update(id: ScheduleId, patch: UpdateScheduleBody): Schedule | undefined;
  delete(id: ScheduleId): boolean;
  /** Records that an occurrence was handled: it started `taskId` (`byHand`: the user pressed Run now), or was skipped for `skip`. */
  markRun(id: ScheduleId, occurrence: string, outcome: { readonly taskId: TaskId; readonly byHand?: boolean } | { readonly skip: string }): void;
}

/** How many of a schedule's newest finished runs come after the last one the user opened. */
const UNOPENED = `(SELECT COUNT(*) FROM schedule_runs r JOIN tasks t ON t.id = r.task_id
  WHERE r.schedule_id = schedules.id AND t.state IN ('done', 'failed') AND t.opened_at IS NULL
    AND r.id > COALESCE((SELECT MAX(r2.id) FROM schedule_runs r2 JOIN tasks t2 ON t2.id = r2.task_id WHERE r2.schedule_id = schedules.id AND t2.opened_at IS NOT NULL), 0)) AS unopened`;

export function openScheduleStore(db: DatabaseSync, now: () => Date = () => new Date()): ScheduleStore {
  const one = (id: string) => db.prepare(`SELECT *, ${UNOPENED} FROM schedules WHERE id = ?`).get(id) as Row | undefined;
  return {
    list: () => (db.prepare(`SELECT *, ${UNOPENED} FROM schedules ORDER BY created_at`).all() as Row[]).map(rowToSchedule),
    get: (id) => {
      const r = one(id);
      return r ? rowToSchedule(r) : undefined;
    },
    create(b) {
      const id = randomUUID();
      db.prepare(
        "INSERT INTO schedules (id, goal, workspace_id, provider, model, roles_json, web_research, time, days, start_without_asking, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
      ).run(id, b.goal, b.workspaceId, b.provider, b.model, b.roles ? JSON.stringify(b.roles) : null, b.webResearch ? 1 : 0, b.time, JSON.stringify(b.days), b.startWithoutAsking ? 1 : 0, now().toISOString());
      return rowToSchedule(one(id)!);
    },
    update(id, p) {
      const cur = one(id);
      if (!cur) return undefined;
      const sets: string[] = [];
      const vals: (string | number)[] = [];
      if (p.goal !== undefined) (sets.push("goal = ?"), vals.push(p.goal));
      if (p.time !== undefined) (sets.push("time = ?"), vals.push(p.time));
      if (p.days !== undefined) (sets.push("days = ?"), vals.push(JSON.stringify(p.days)));
      if (p.startWithoutAsking !== undefined) (sets.push("start_without_asking = ?"), vals.push(p.startWithoutAsking ? 1 : 0));
      if (p.enabled !== undefined) (sets.push("enabled = ?"), vals.push(p.enabled ? 1 : 0));
      // A changed time or a re-enabled schedule counts from now: it must not fire at once for an occurrence already past.
      if (p.time !== undefined || p.days !== undefined || p.enabled === true) (sets.push("last_run_at = ?"), vals.push(now().toISOString()));
      db.prepare(`UPDATE schedules SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
      return rowToSchedule(one(id)!);
    },
    delete: (id) => Number(db.prepare("DELETE FROM schedules WHERE id = ?").run(id).changes) > 0,
    markRun(id, occurrence, outcome) {
      db.prepare("INSERT INTO schedule_runs (schedule_id, occurrence, handled_at, task_id, skip, by_hand) VALUES (?, ?, ?, ?, ?, ?)").run(
        id,
        occurrence,
        now().toISOString(),
        "taskId" in outcome ? outcome.taskId : null,
        "skip" in outcome ? outcome.skip : null,
        "taskId" in outcome && outcome.byHand ? 1 : 0,
      );
      if ("taskId" in outcome) db.prepare("UPDATE schedules SET last_run_at = ?, last_task_id = ?, last_skip = NULL WHERE id = ?").run(occurrence, outcome.taskId, id);
      else db.prepare("UPDATE schedules SET last_run_at = ?, last_skip = ? WHERE id = ?").run(occurrence, outcome.skip, id);
    },
  };
}
