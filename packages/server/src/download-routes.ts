import { AppError, StartDownloadBody, type Download } from "@co/core";
import type { DownloadsService } from "./downloads.ts";
import { SECURITY_HEADERS, openSse, readJsonBody, sendJson, type Route } from "./http.ts";

const ID = "([0-9a-fA-F-]{36})";

export function buildDownloadRoutes(downloads: DownloadsService): Route[] {
  return [
    {
      method: "POST",
      pattern: /^\/api\/downloads$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, StartDownloadBody);
        sendJson(res, 202, { download: downloads.start(body.provider, body.model) });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/downloads\/stream$/,
      handler: async ({ res, signal }) => {
        const sse = openSse<Download[]>(res);
        const unsubscribe = downloads.subscribe((list) => sse.send(list));
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        unsubscribe();
        sse.end();
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/downloads/${ID}/cancel$`),
      handler: async ({ res, params }) => {
        if (!params[0]) throw new AppError("validation_failed", "Missing download id.");
        downloads.cancel(params[0]);
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
