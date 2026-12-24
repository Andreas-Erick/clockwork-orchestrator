import { ContainerEnvironment } from "@co/core";
import type { ContainerService } from "./containers.ts";
import { parseOrThrow, sendJson, type Route } from "./http.ts";

/** Whether Docker is ready for folders that run their commands in a container (ADR-0034). */
export function buildContainerRoutes(containers: ContainerService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/containers$/, handler: async ({ res }) => sendJson(res, 200, await containers.status()) },
    {
      method: "POST",
      pattern: /^\/api\/containers\/images\/(node|python)$/,
      handler: async ({ res, params }) => {
        containers.download(parseOrThrow(ContainerEnvironment, params[0]));
        sendJson(res, 202, await containers.status());
      },
    },
  ];
}
