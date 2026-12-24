import { AppError, ImportSkillBody, SkillFolder, WriteSkillBody } from "@co/core";
import { MAX_MESSAGE_BODY_BYTES, SECURITY_HEADERS, readJsonBody, sendJson, type Route } from "./http.ts";
import type { SkillService } from "./skills.ts";

const ID = /^\/api\/skills\/([0-9a-f-]{36})$/;

export function buildSkillRoutes(skills: SkillService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/skills$/, handler: async ({ res }) => sendJson(res, 200, { skills: skills.list() }) },
    { method: "POST", pattern: /^\/api\/skills$/, handler: async ({ req, res }) => sendJson(res, 201, { skill: skills.write(await readJsonBody(req, WriteSkillBody)) }) },
    { method: "POST", pattern: /^\/api\/skills\/preview$/, handler: async ({ req, res }) => sendJson(res, 200, skills.preview(await readJsonBody(req, SkillFolder, MAX_MESSAGE_BODY_BYTES))) },
    { method: "POST", pattern: /^\/api\/skills\/import$/, handler: async ({ req, res }) => sendJson(res, 201, { skill: skills.import(await readJsonBody(req, ImportSkillBody, MAX_MESSAGE_BODY_BYTES)) }) },
    { method: "PUT", pattern: ID, handler: async ({ req, res, params }) => sendJson(res, 200, { skill: skills.update(params[0]!, await readJsonBody(req, WriteSkillBody)) }) },
    {
      method: "DELETE",
      pattern: ID,
      handler: async ({ res, params }) => {
        if (!skills.remove(params[0]!)) throw new AppError("not_found", "That skill was already removed.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
