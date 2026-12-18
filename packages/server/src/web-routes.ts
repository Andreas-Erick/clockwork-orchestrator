import { AppError } from "@co/core";
import { readJsonBody, sendJson, SECURITY_HEADERS, type Route } from "./http.ts";
import { SOURCE_LABELS, type WebClient } from "./web-search.ts";
import { ApiKeyBody, isSearchKeyName, type SearchKeyName, type WebSettings } from "./web-settings.ts";

const KEY_PATH = /^\/api\/web\/([a-z]+)-key$/;

export function buildWebRoutes(settings: WebSettings, web: WebClient): Route[] {
  const status = () => {
    const available = new Set(web.sources());
    return {
      braveConfigured: settings.key("brave") !== null,
      openalexConfigured: settings.key("openalex") !== null,
      sources: (Object.keys(SOURCE_LABELS) as (keyof typeof SOURCE_LABELS)[]).map((id) => ({ id, label: SOURCE_LABELS[id], available: available.has(id) })),
    };
  };
  const keyName = (raw: string | undefined): SearchKeyName => {
    if (!isSearchKeyName(raw)) throw new AppError("not_found", "There is no such search service.");
    return raw;
  };
  return [
    { method: "GET", pattern: /^\/api\/web$/, handler: async ({ res }) => sendJson(res, 200, status()) },
    {
      method: "PUT",
      pattern: KEY_PATH,
      handler: async ({ req, res, params }) => {
        await settings.setKey(keyName(params[0]), (await readJsonBody(req, ApiKeyBody)).key);
        sendJson(res, 200, status());
      },
    },
    {
      method: "DELETE",
      pattern: KEY_PATH,
      handler: async ({ res, params }) => {
        settings.clearKey(keyName(params[0]));
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
