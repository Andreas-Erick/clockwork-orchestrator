import { z } from "zod";
import {
  AcceptProposalBody,
  AppError,
  CreateGoldenCaseBody,
  MOVEMENT_PROFILES,
  GENERIC_PROFILE,
  ModelRef,
  RunGoldenBody,
  RunHorologistBody,
  TaskId,
  type GoldenAssertion,
  type GoldenStreamEvent,
  type HorologistStreamEvent,
} from "@co/core";
import type { GoldenService } from "./golden.ts";
import type { HorologistService } from "./horologist.ts";
import { openSse, readJsonBody, sendJson, type Route } from "./http.ts";
import type { ProfileRegistry } from "./profiles.ts";
import type { Regulator } from "./regulator.ts";
import type { TaskStore } from "./task-store.ts";
import { scoutWorkspace } from "./tools.ts";

const ModelQuery = z.strictObject({ provider: ModelRef.shape.provider, model: ModelRef.shape.model });

async function streamOrError<T extends { type: string }>(
  res: Parameters<Route["handler"]>[0]["res"],
  signal: AbortSignal,
  log: Parameters<Route["handler"]>[0]["log"],
  work: (send: (e: T) => void) => Promise<void>,
  errorEvent: (code: string, message: string) => T,
): Promise<void> {
  const sse = openSse<T>(res);
  try {
    await work(sse.send);
  } catch (err) {
    if (!signal.aborted) {
      const appErr = err instanceof AppError ? err : new AppError("internal", "The run failed.", { cause: err });
      log.error("golden_stream_failed", { err, code: appErr.code });
      sse.send(errorEvent(appErr.code, appErr.message));
    }
  } finally {
    sse.end();
  }
}

export function buildGoldenRoutes(deps: { golden: GoldenService; horologist: HorologistService; profiles: ProfileRegistry; regulator: Regulator; tasks: TaskStore }): Route[] {
  const { golden, horologist, profiles, regulator, tasks } = deps;
  return [
    { method: "GET", pattern: /^\/api\/golden\/cases$/, handler: async ({ res }) => sendJson(res, 200, { cases: golden.listCases() }) },
    {
      method: "POST",
      pattern: /^\/api\/golden\/cases$/,
      handler: async ({ req, res }) => sendJson(res, 201, { case: golden.createCase(await readJsonBody(req, CreateGoldenCaseBody)) }),
    },
    {
      method: "DELETE",
      pattern: /^\/api\/golden\/cases\/([0-9a-f-]{36})$/,
      handler: async ({ res, params }) => {
        if (!golden.deleteCase(params[0]!)) throw new AppError("not_found", "That golden case doesn't exist.");
        res.writeHead(204).end();
      },
    },
    {
      // Pin a finished run's plan as a planner case: same goal and a fresh workspace map, graded by the plan's shape.
      method: "POST",
      pattern: /^\/api\/golden\/pin-task\/([0-9a-f-]{36})$/,
      handler: async ({ res, params, signal }) => {
        const taskId = TaskId.parse(params[0]);
        const task = tasks.getTask(taskId);
        if (!task?.plan) throw new AppError("not_found", "That run has no plan to pin.");
        const ws = tasks.getWorkspace(task.workspaceId);
        if (!ws) throw new AppError("not_found", "The workspace for this run was removed.");
        if (ws.sensitive) throw new AppError("validation_failed", "Runs in sensitive workspaces can't be pinned: the case would store the folder's file list.");
        const map = await scoutWorkspace(ws.path, signal).catch(() => "(could not list the folder)");
        const tools = [...new Set(task.plan.subtasks.flatMap((s) => s.tools))].filter((t) => !t.startsWith("mcp__")).slice(0, 6);
        const assertions: GoldenAssertion[] = [
          { kind: "plan_valid" },
          ...tools.map((tool): GoldenAssertion => ({ kind: "plan_uses_tool", tool })),
          { kind: "plan_max_steps", max: Math.min(8, task.plan.subtasks.length + 1) },
        ];
        const created = golden.createCase({
          title: task.goal.slice(0, 200),
          role: "planner",
          input: { prompt: task.goal, context: map.slice(0, 40_000), readOnly: ws.readOnly },
          assertions,
          source: "pinned_task",
        });
        sendJson(res, 201, { case: created });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/golden\/run$/,
      handler: async ({ req, res, signal, log }) => {
        const body = await readJsonBody(req, RunGoldenBody);
        await streamOrError<GoldenStreamEvent>(
          res,
          signal,
          log,
          (send) => golden.run({ provider: body.provider, model: body.model }, body.caseIds, send, signal),
          (code, message) => ({ type: "error", code, message }),
        );
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/golden\/runs$/,
      handler: async ({ res, url }) => {
        const q = ModelQuery.safeParse({ provider: url.searchParams.get("provider") ?? undefined, model: url.searchParams.get("model") ?? undefined });
        sendJson(res, 200, { runs: golden.listRuns(q.success ? q.data : null, 20) });
      },
    },
    { method: "GET", pattern: /^\/api\/golden\/certificates$/, handler: async ({ res }) => sendJson(res, 200, { certificates: golden.certificates() }) },
    { method: "GET", pattern: /^\/api\/regulator$/, handler: async ({ res }) => sendJson(res, 200, { models: regulator.all() }) },
    {
      method: "GET",
      pattern: /^\/api\/profiles$/,
      handler: async ({ res }) => sendJson(res, 200, { profiles: [...MOVEMENT_PROFILES, GENERIC_PROFILE], overrides: profiles.listOverrides() }),
    },
    {
      method: "DELETE",
      pattern: /^\/api\/profiles\/overrides\/(.+)$/,
      handler: async ({ res, params }) => {
        if (!profiles.removeOverride(decodeURIComponent(params[0]!))) throw new AppError("not_found", "That model has no saved adjustments.");
        res.writeHead(204).end();
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/horologist\/run$/,
      handler: async ({ req, res, signal, log }) => {
        const body = await readJsonBody(req, RunHorologistBody);
        await streamOrError<HorologistStreamEvent>(
          res,
          signal,
          log,
          (send) => horologist.run(body, send, signal),
          (code, message) => ({ type: "error", code, message }),
        );
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/horologist\/accept$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, AcceptProposalBody);
        sendJson(res, 200, { override: horologist.accept(body.model, body.proposal) });
      },
    },
  ];
}
