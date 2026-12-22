import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@co/core";
import type { App } from "../src/app.ts";
import { bootApp, fakeOllama, ndjson, postJson, readSse, tempDir } from "./harness.ts";

async function setup(sensitive: boolean) {
  const { app } = await bootApp({ ollama: fakeOllama({ chat: (_req, _raw, res) => res.end(ndjson([{ message: { content: "Along the coast." } }, { done: true, eval_count: 3 }])) }) });
  const dir = tempDir("co-unprepared-");
  writeFileSync(path.join(dir, "birds.md"), "Pelicans migrate along the western coast each spring.\n");
  const created = await postJson(app, "/api/workspaces", { path: dir, readOnly: true, sensitive });
  expect(created.status).toBe(201);
  return { app, workspaceId: ((await created.json()) as { workspace: { id: string } }).workspace.id };
}

async function ask(app: App, workspaceId: string) {
  const { conversation } = (await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } };
  const events = await readSse<ChatStreamEvent>(
    await postJson(app, `/api/conversations/${conversation.id}/messages`, { provider: "ollama", model: "m", effort: "instant", content: "Where do pelicans migrate?", workspaceId }),
  );
  return { notices: events.flatMap((e) => (e.type === "notice" ? [e] : [])), done: events.some((e) => e.type === "done") };
}

describe("chat with a folder that can't be searched", () => {
  it("still answers, and says the files weren't used and how to change that, until the folder is prepared", async () => {
    const { app, workspaceId } = await setup(false);
    const before = await ask(app, workspaceId);
    expect(before.done).toBe(true);
    expect(before.notices).toEqual([{ type: "notice", code: "folder_not_prepared", message: expect.stringContaining("choose Prepare for search") }]);

    expect((await postJson(app, `/api/workspaces/${workspaceId}/index`)).status).toBe(200);
    expect((await ask(app, workspaceId)).notices).toEqual([]);
  });

  it("doesn't suggest preparing a sensitive folder, which is never searched", async () => {
    const { app, workspaceId } = await setup(true);
    const { notices, done } = await ask(app, workspaceId);
    expect(done).toBe(true);
    expect(notices).toEqual([{ type: "notice", code: "folder_not_prepared", message: expect.stringContaining("marked sensitive") }]);
  });
});
