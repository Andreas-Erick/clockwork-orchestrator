import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { AppError, ResearchGapsBody, ResearchGatherBody, ResearchPlanBody, ResearchReportBody, SaveReportBody, reportFileName, type ResearchReportEvent } from "@co/core";
import { MAX_MESSAGE_BODY_BYTES, openSse, readJsonBody, sendJson, type Route } from "./http.ts";
import { resolveInside } from "./path-guard.ts";
import type { ResearchService } from "./research.ts";
import type { TaskStore } from "./task-store.ts";

const MAX_NAME_TRIES = 50;

/** Writes a report into the folder without overwriting anything: "… (2).md" when the name is taken. */
export async function saveReport(rootReal: string, relative: string, markdown: string): Promise<string> {
  const ext = path.extname(relative);
  const stem = relative.slice(0, relative.length - ext.length);
  for (let i = 1; i <= MAX_NAME_TRIES; i++) {
    const name = i === 1 ? relative : `${stem} (${i})${ext}`;
    const file = await resolveInside(rootReal, name);
    await mkdir(path.dirname(file), { recursive: true });
    try {
      await writeFile(file, markdown, { encoding: "utf8", flag: "wx" });
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new AppError("conflict", "There are already many reports with this name. Rename the report and save again.");
}

export function buildResearchRoutes(deps: { research: ResearchService; tasks: TaskStore; now?: () => Date }): Route[] {
  return [
    {
      method: "POST",
      pattern: /^\/api\/research\/plan$/,
      handler: async ({ req, res, signal }) => sendJson(res, 200, await deps.research.plan(await readJsonBody(req, ResearchPlanBody), signal)),
    },
    {
      method: "POST",
      pattern: /^\/api\/research\/gather$/,
      handler: async ({ req, res, signal }) => sendJson(res, 200, await deps.research.gather(await readJsonBody(req, ResearchGatherBody), signal)),
    },
    {
      method: "POST",
      pattern: /^\/api\/research\/gaps$/,
      handler: async ({ req, res, signal }) => sendJson(res, 200, await deps.research.gaps(await readJsonBody(req, ResearchGapsBody, MAX_MESSAGE_BODY_BYTES), signal)),
    },
    {
      method: "POST",
      pattern: /^\/api\/research\/report$/,
      handler: async ({ req, res, signal }) => {
        const body = await readJsonBody(req, ResearchReportBody, MAX_MESSAGE_BODY_BYTES);
        const sse = openSse<ResearchReportEvent>(res);
        try {
          await deps.research.report(body, (ev) => sse.send(ev), signal);
        } catch (err) {
          if (!signal.aborted) sse.send({ type: "error", code: err instanceof AppError ? err.code : "internal", message: err instanceof AppError ? err.message : "Writing the report failed." });
        } finally {
          sse.end();
        }
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/research\/save$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, SaveReportBody);
        const ws = deps.tasks.getWorkspace(body.workspaceId);
        if (!ws) throw new AppError("not_found", "That folder doesn't exist.");
        if (ws.readOnly) throw new AppError("forbidden", "This folder is read-only. Pick another folder to save the report in.");
        const saved = await saveReport(ws.path, reportFileName(body.title, (deps.now ?? (() => new Date()))()), body.markdown);
        sendJson(res, 201, { path: saved, folder: ws.name });
      },
    },
  ];
}
