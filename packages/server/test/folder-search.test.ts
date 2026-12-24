import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { folderSearch, offeredTools } from "../src/tools.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, postJson, startTask, tempDir, waitForTaskState } from "./harness.ts";

const ctx = { rootReal: ".", readOnly: true, signal: new AbortController().signal };

describe("folder_search", () => {
  it("is offered only for an indexed folder", () => {
    expect(offeredTools(true)).not.toContain("folder_search");
    expect(offeredTools(true, false, false, true)).toContain("folder_search");
  });

  it("names where each passage is, so fs_read can open it, and says how sure the search is", async () => {
    const run = (cragStatus: "grounded" | "abstained") =>
      folderSearch.run(
        { question: "recall?" },
        { ...ctx, folderSearch: async () => ({ cragStatus, passages: [{ source: "a.pdf#page=3", startLine: 1, endLine: 4, content: "Recall rose." }, { source: "notes.md", startLine: 5, endLine: 9, content: "x".repeat(5_000) }] }) },
      );
    const out = await run("grounded");
    expect(out).toContain("1. a.pdf#page=3\nRecall rose.");
    expect(out).toContain("2. notes.md:L5-L9");
    expect(out.length).toBeLessThan(2_000);
    expect(await run("abstained")).toMatch(/^These passages probably don't answer/);
    await expect(folderSearch.run({ question: "recall?" }, ctx)).rejects.toThrow(/isn't indexed/);
  });

  it("answers a task step from the index, and isn't offered in a sensitive folder", async () => {
    const planners: string[] = [];
    let step = 0;
    let toolReply = "";
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          const body = JSON.parse(raw) as { format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[] };
          const say = (content: string) => res.end(ndjson([{ message: { content } }, { done: true, eval_count: 3 }]));
          if (body.format?.properties && "outcome" in body.format.properties) return void say(JSON.stringify({ reasoning: "r", outcome: "completed", summary: "s" }));
          if (body.format) {
            planners.push(body.messages.map((m) => m.content).join("\n"));
            return void say(JSON.stringify({ reasoning: "look it up", subtasks: [{ goal: "Find the pelican route", tools: ["folder_search"], check: { kind: "none" } }] }));
          }
          const tool = body.messages.find((m) => m.role === "tool");
          if (tool) toolReply = tool.content;
          if (step++ === 0) return void res.end(ndjson([{ message: { tool_calls: [{ function: { name: "folder_search", arguments: { question: "Where do pelicans migrate?" } } }] } }, { done: true, eval_count: 3 }]));
          say("Along the coast.");
        },
      }),
    });
    const dir = tempDir("co-folder-search-");
    writeFileSync(path.join(dir, "birds.md"), "Pelicans migrate along the western coast each spring.\n");
    const ws = await createWorkspace(app, dir);
    expect((await postJson(app, `/api/workspaces/${ws}/index`)).status).toBe(200);
    const task = await startTask(app, ws, "Where do pelicans migrate?");
    await waitForTaskState(app, task, "awaiting_plan_approval");
    expect(planners[0]).toContain("- folder_search:");

    expect((await postJson(app, `/api/tasks/${task}/approve`)).status).toBe(204);
    await waitForTaskState(app, task, "done");
    expect(toolReply).toContain("birds.md:L1-L");
    expect(toolReply).toContain("western coast");

    const created = await postJson(app, "/api/workspaces", { path: tempDir("co-folder-sens-"), sensitive: true });
    const sensitive = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    await waitForTaskState(app, await startTask(app, sensitive, "Anything"), "awaiting_plan_approval");
    expect(planners[1]).not.toContain("folder_search");

    // marked sensitive after it was indexed
    app.store.database.prepare("UPDATE workspaces SET sensitive = 1 WHERE id = ?").run(ws);
    await waitForTaskState(app, await startTask(app, ws, "Again"), "awaiting_plan_approval");
    expect(planners[2]).not.toContain("folder_search");
  });
});
