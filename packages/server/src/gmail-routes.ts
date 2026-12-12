import { ConnectGmailBody } from "@co/core";
import type { GmailService } from "./gmail.ts";
import { SECURITY_HEADERS, readJsonBody, sendJson, type Route } from "./http.ts";

export function buildGmailRoutes(gmail: GmailService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/gmail$/, handler: async ({ res }) => sendJson(res, 200, gmail.status()) },
    {
      method: "POST",
      pattern: /^\/api\/gmail\/connect$/,
      handler: async ({ req, res }) => sendJson(res, 200, await gmail.beginConnect(await readJsonBody(req, ConnectGmailBody))),
    },
    /** Signs in again with the saved OAuth client, after Google ended the old sign-in. */
    { method: "POST", pattern: /^\/api\/gmail\/reconnect$/, handler: async ({ res }) => sendJson(res, 200, await gmail.beginConnect()) },
    {
      method: "DELETE",
      pattern: /^\/api\/gmail$/,
      handler: async ({ res }) => {
        await gmail.disconnect();
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
