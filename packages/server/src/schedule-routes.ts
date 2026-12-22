import { AppError, CreateScheduleBody, ScheduleId, UpdateScheduleBody } from "@co/core";
import type { EnginesService } from "./engines.ts";
import { SECURITY_HEADERS, parseOrThrow, readJsonBody, sendJson, type Route } from "./http.ts";
import type { ScheduleStore } from "./schedule-store.ts";
import type { ScheduleService } from "./schedules.ts";
import type { TaskStore } from "./task-store.ts";

const ID = "([0-9a-fA-F-]{36})";

export function buildScheduleRoutes(deps: { schedules: ScheduleStore; service: ScheduleService; tasks: TaskStore; engines: EnginesService }): Route[] {
  const requireId = (raw: string | undefined) => parseOrThrow(ScheduleId, raw);
  return [
    { method: "GET", pattern: /^\/api\/schedules$/, handler: async ({ res }) => sendJson(res, 200, { schedules: deps.schedules.list() }) },
    {
      method: "POST",
      pattern: /^\/api\/schedules$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, CreateScheduleBody);
        if (!deps.tasks.getWorkspace(body.workspaceId)) throw new AppError("not_found", "That folder isn't in Clockwork any more.");
        if (!deps.engines.provider(body.provider)) throw new AppError("validation_failed", `Unknown engine "${body.provider}".`);
        sendJson(res, 201, { schedule: deps.schedules.create(body) });
      },
    },
    {
      method: "PATCH",
      pattern: new RegExp(`^/api/schedules/${ID}$`),
      handler: async ({ req, res, params }) => {
        const schedule = deps.schedules.update(requireId(params[0]), await readJsonBody(req, UpdateScheduleBody));
        if (!schedule) throw new AppError("not_found", "That schedule doesn't exist.");
        sendJson(res, 200, { schedule });
      },
    },
    {
      method: "DELETE",
      pattern: new RegExp(`^/api/schedules/${ID}$`),
      handler: async ({ res, params }) => {
        if (!deps.schedules.delete(requireId(params[0]))) throw new AppError("not_found", "That schedule doesn't exist.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/schedules/${ID}/run$`),
      handler: async ({ res, params }) => sendJson(res, 201, { task: deps.service.runNow(requireId(params[0])) }),
    },
  ];
}
