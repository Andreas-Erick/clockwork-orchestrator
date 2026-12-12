import { AddVoiceSampleBody, AppError, DescribeVoiceBody, ImportSentMailBody, VoiceDescriptionBody } from "@co/core";
import type { GmailService } from "./gmail.ts";
import { readJsonBody, sendJson, SECURITY_HEADERS, type Route } from "./http.ts";
import type { VoiceService } from "./voice-service.ts";

export function buildVoiceRoutes(voice: VoiceService, gmail: GmailService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/voice$/, handler: async ({ res }) => sendJson(res, 200, voice.state()) },
    {
      method: "POST",
      pattern: /^\/api\/voice\/samples$/,
      handler: async ({ req, res }) => {
        voice.addSample(await readJsonBody(req, AddVoiceSampleBody));
        sendJson(res, 201, voice.state());
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/voice\/samples\/([0-9a-f-]{36})$/,
      handler: async ({ res, params }) => {
        if (!voice.deleteSample(params[0]!)) throw new AppError("not_found", "That sample doesn't exist.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "PUT",
      pattern: /^\/api\/voice\/description$/,
      handler: async ({ req, res }) => {
        voice.setDescription((await readJsonBody(req, VoiceDescriptionBody)).description);
        sendJson(res, 200, voice.state());
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/voice\/describe$/,
      handler: async ({ req, res, signal }) => {
        await voice.describe(await readJsonBody(req, DescribeVoiceBody), signal);
        sendJson(res, 200, voice.state());
      },
    },
    {
      // Reads the user's own sent mail, so it needs Gmail connected; nothing leaves the machine.
      method: "POST",
      pattern: /^\/api\/voice\/import-gmail$/,
      handler: async ({ req, res, signal }) => {
        const { max } = await readJsonBody(req, ImportSentMailBody);
        const result = await voice.importSentMail(gmail.client(), max, signal);
        sendJson(res, 200, { ...result, state: voice.state() });
      },
    },
  ];
}
