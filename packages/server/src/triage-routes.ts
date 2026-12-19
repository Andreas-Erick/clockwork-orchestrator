import { AppError } from "@co/core";
import { SECURITY_HEADERS, sendJson, type Route } from "./http.ts";
import type { TriageService } from "./triage.ts";

/** The user's own label decisions: read them, delete one, delete all (ADR-0028). */
export function buildTriageRoutes(triage: TriageService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/triage$/, handler: async ({ res }) => sendJson(res, 200, triage.list()) },
    {
      method: "DELETE",
      pattern: /^\/api\/triage$/,
      handler: async ({ res }) => {
        triage.removeAll();
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/triage\/([0-9a-f-]{36})$/,
      handler: async ({ res, params }) => {
        if (!triage.remove(params[0]!)) throw new AppError("not_found", "That decision was already deleted.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
