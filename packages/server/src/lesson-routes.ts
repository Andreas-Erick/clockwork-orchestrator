import { AddEditLessonBody, AppError } from "@co/core";
import { SECURITY_HEADERS, readJsonBody, sendJson, type Route } from "./http.ts";
import type { LessonService } from "./lessons.ts";

export function buildLessonRoutes(lessons: LessonService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/lessons$/, handler: async ({ res }) => sendJson(res, 200, lessons.list()) },
    {
      method: "POST",
      pattern: /^\/api\/lessons$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, AddEditLessonBody);
        lessons.record({ kind: "edit", audience: body.instruction, topic: "", draft: body.draft, approved: body.approved });
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/lessons$/,
      handler: async ({ res }) => {
        lessons.removeAll();
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/lessons\/([0-9a-f-]{36})$/,
      handler: async ({ res, params }) => {
        if (!lessons.remove(params[0]!)) throw new AppError("not_found", "That example was already deleted.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
