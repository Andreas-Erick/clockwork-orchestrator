import { AppError, ConnectGmailBody, GmailSignInBody } from "@co/core";
import type { GmailService } from "./gmail.ts";
import { SECURITY_HEADERS, readJsonBody, sendJson, type Route } from "./http.ts";
import type { TriageService } from "./triage.ts";

export function buildGmailRoutes(gmail: GmailService, triage: TriageService): Route[] {
  const noContent = (res: Parameters<Route["handler"]>[0]["res"]) => {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
  };
  return [
    { method: "GET", pattern: /^\/api\/gmail$/, handler: async ({ res }) => sendJson(res, 200, gmail.status()) },
    {
      method: "POST",
      pattern: /^\/api\/gmail\/connect$/,
      handler: async ({ req, res }) => sendJson(res, 200, await gmail.beginConnect(await readJsonBody(req, ConnectGmailBody))),
    },
    /** Signs in with the saved key: another account, or `account` again after Google ended its sign-in. */
    {
      method: "POST",
      pattern: /^\/api\/gmail\/reconnect$/,
      handler: async ({ req, res }) => {
        const { account } = await readJsonBody(req, GmailSignInBody);
        sendJson(res, 200, await gmail.beginConnect(undefined, account));
      },
    },
    /** Stops waiting for a browser sign-in; connected accounts stay. */
    {
      method: "DELETE",
      pattern: /^\/api\/gmail\/sign-in$/,
      handler: async ({ res }) => {
        gmail.cancelSignIn();
        noContent(res);
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/gmail\/accounts\/([^/]+)$/,
      handler: async ({ res, params }) => {
        let account: string;
        try {
          account = decodeURIComponent(params[0] ?? "");
        } catch {
          throw new AppError("validation_failed", "That isn't an email address.");
        }
        await gmail.disconnect(account);
        triage.removeAccount(account);
        noContent(res);
      },
    },
  ];
}
