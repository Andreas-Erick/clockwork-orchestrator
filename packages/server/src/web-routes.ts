import { readJsonBody, sendJson, SECURITY_HEADERS, type Route } from "./http.ts";
import { SOURCE_LABELS, type WebClient } from "./web-search.ts";
import { BraveKeyBody, type WebSettings } from "./web-settings.ts";

export function buildWebRoutes(settings: WebSettings, web: WebClient): Route[] {
  const status = () => {
    const available = new Set(web.sources());
    return {
      braveConfigured: settings.braveKey() !== null,
      sources: (Object.keys(SOURCE_LABELS) as (keyof typeof SOURCE_LABELS)[]).map((id) => ({ id, label: SOURCE_LABELS[id], available: available.has(id) })),
    };
  };
  return [
    { method: "GET", pattern: /^\/api\/web$/, handler: async ({ res }) => sendJson(res, 200, status()) },
    {
      method: "PUT",
      pattern: /^\/api\/web\/brave-key$/,
      handler: async ({ req, res }) => {
        await settings.setBraveKey((await readJsonBody(req, BraveKeyBody)).key);
        sendJson(res, 200, status());
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/web\/brave-key$/,
      handler: async ({ res }) => {
        settings.clearBraveKey();
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
