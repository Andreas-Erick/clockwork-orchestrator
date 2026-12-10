import { IntelTaskCategory, ScanIntelBody } from "@co/core";
import { readJsonBody, sendJson, type Route } from "./http.ts";
import type { IntelRadarService } from "./intel-radar.ts";

export function buildIntelRoutes(intel: IntelRadarService): Route[] {
  return [
    {
      method: "GET",
      pattern: /^\/api\/intel\/latest$/,
      handler: async ({ url, res }) => {
        const rawTask = url.searchParams.get("task");
        const parsedTask = rawTask ? IntelTaskCategory.safeParse(rawTask) : null;
        const report = intel.getLatest(parsedTask?.success ? parsedTask.data : undefined);
        sendJson(res, 200, { report });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/intel\/scan$/,
      handler: async ({ req, res, signal }) => {
        const body = await readJsonBody(req, ScanIntelBody);
        const report = await intel.scan(body, signal);
        sendJson(res, 200, { report });
      },
    },
  ];
}
