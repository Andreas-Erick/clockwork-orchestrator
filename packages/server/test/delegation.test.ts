import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { App } from "../src/app.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, postJson, startTask, taskView, tempDir, waitForTaskState, type FakeRoute } from "./harness.ts";

interface ChatBody {
  format?: { properties?: Record<string, unknown> };
  messages: { role: string; content: string }[];
  tools?: unknown[];
}

const isPlanner = (b: ChatBody) => b.format?.properties !== undefined && "subtasks" in b.format.properties;
const isReport = (b: ChatBody) => b.format?.properties !== undefined && "outcome" in b.format.properties;
const isWorker = (b: ChatBody) => !isPlanner(b) && !isReport(b);

const toolCall = (name: string, args: Record<string, unknown>, evalCount = 20) => [{ message: { tool_calls: [{ function: { name, arguments: args } }] } }, { done: true, eval_count: evalCount }];
const text = (content: string) => [{ message: { content } }, { done: true, eval_count: 5 }];

interface Script {
  /** Planner replies in order; the last one repeats. */
  readonly plans: readonly unknown[];
  /** Worker reply for the n-th worker call (0-based) of the whole run. */
  readonly worker: (body: ChatBody, n: number) => unknown[];
  readonly report?: { outcome: "completed" | "blocked"; summary: string };
}

/** A scripted model behind a fake Ollama; every request body is recorded in `seen`. */
function scripted(script: Script, seen: ChatBody[] = []): FakeRoute {
  let planCalls = 0;
  let workerCalls = 0;
  return fakeOllama({
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as ChatBody;
      seen.push(body);
      res.writeHead(200);
      if (isPlanner(body)) {
        const plan = script.plans[Math.min(planCalls++, script.plans.length - 1)];
        return void res.end(ndjson([{ message: { content: JSON.stringify(plan) } }, { done: true, eval_count: 50 }]));
      }
      if (isReport(body)) {
        const r = script.report ?? { outcome: "completed", summary: "Created hello.txt" };
        return void res.end(ndjson(text(JSON.stringify({ reasoning: "ok", ...r }))));
      }
      res.end(ndjson(script.worker(body, workerCalls++)));
    },
  });
}

const step = (tools: string[], check: unknown = { kind: "none" }, goal = "Do the step") => ({ goal, tools, check });
const plan = (...subtasks: unknown[]) => ({ reasoning: "Plan.", subtasks });

const WRITE_PLAN = plan({ goal: "Write hello.txt with the text hi", tools: ["fs_write", "rm_rf_everything"], check: { kind: "file_exists", path: "hello.txt" } });
const writeOnce = (b: ChatBody) => (b.messages.some((m) => m.role === "tool") ? text("Wrote hello.txt.") : toolCall("fs_write", { path: "hello.txt", content: "hi\n" }));

async function setup(script: Script, opts: { readOnly?: boolean; seen?: ChatBody[] } = {}): Promise<{ app: App; ws: string; id: string }> {
  const ws = tempDir("co-ws-");
  const { app } = await bootApp({ ollama: scripted(script, opts.seen) });
  const id = await startTask(app, await createWorkspace(app, ws, opts.readOnly ?? false));
  return { app, ws, id };
}

async function approvePlan(app: App, id: string): Promise<void> {
  await waitForTaskState(app, id, "awaiting_plan_approval");
  expect((await postJson(app, `/api/tasks/${id}/approve`)).status).toBe(204);
}

async function pendingCall(app: App, id: string) {
  await expect.poll(async () => (await taskView(app, id)).toolCalls.some((c) => c.status === "pending_approval")).toBe(true);
  return (await taskView(app, id)).toolCalls.find((c) => c.status === "pending_approval")!;
}

const decide = (app: App, callId: string, body: unknown) => postJson(app, `/api/tool-calls/${callId}/decision`, body);

describe("delegation: happy path and approvals", () => {
  it("plans, waits for plan approval, gates the write on the user, verifies the file and finishes", async () => {
    const seen: ChatBody[] = [];
    const { app, ws, id } = await setup({ plans: [WRITE_PLAN], worker: writeOnce }, { seen });

    const planned = await waitForTaskState(app, id, "awaiting_plan_approval");
    expect(planned.subtasks[0]?.tools).toEqual(["fs_write"]); // unknown tool stripped
    expect(seen.find(isPlanner)?.tools).toBeUndefined(); // no tools in the planning call

    await postJson(app, `/api/tasks/${id}/approve`);
    const gated = await waitForTaskState(app, id, "awaiting_tool_approval");
    const call = gated.toolCalls.find((c) => c.status === "pending_approval")!;
    expect(call.preview).toMatchObject({ kind: "write", path: "hello.txt", isNew: true, added: 2 });
    expect(existsSync(path.join(ws, "hello.txt"))).toBe(false); // nothing written before approval
    expect(seen.find((b) => b.tools !== undefined)?.format).toBeUndefined(); // tools and schema never in the same call

    expect((await decide(app, call.id, { decision: "approve" })).status).toBe(204);
    const done = await waitForTaskState(app, id, "done");
    expect(readFileSync(path.join(ws, "hello.txt"), "utf8")).toBe("hi\n");
    expect(done.subtasks[0]).toMatchObject({ state: "succeeded", summary: "Created hello.txt" });
    expect(done.task.summary).toContain("Created hello.txt");
    expect((await decide(app, call.id, { decision: "approve" })).status).toBe(409);
  });

  it("never writes a denied change, and stops a model that repeats the exact denied action", async () => {
    const { app, ws, id } = await setup({ plans: [WRITE_PLAN], worker: () => toolCall("fs_write", { path: "hello.txt", content: "hi\n" }) });
    await approvePlan(app, id);
    await decide(app, (await pendingCall(app, id)).id, { decision: "deny", reason: "not now" });
    const v = await waitForTaskState(app, id, "failed");
    expect(existsSync(path.join(ws, "hello.txt"))).toBe(false);
    expect(v.subtasks[0]?.state).toBe("failed");
    expect(v.task.error).toMatch(/repeated an action you denied/);
    expect(v.toolCalls.filter((c) => c.status === "denied")).toHaveLength(1);
  });

  it("asks again when the model changes a denied action", async () => {
    const { app, id } = await setup({
      plans: [WRITE_PLAN],
      worker: (_b, n) => toolCall("fs_write", { path: "hello.txt", content: n === 0 ? "first\n" : "second\n" }),
    });
    await approvePlan(app, id);
    const first = await pendingCall(app, id);
    await decide(app, first.id, { decision: "deny" });
    await expect.poll(async () => (await taskView(app, id)).toolCalls.filter((c) => c.status === "pending_approval" && c.id !== first.id).length).toBe(1);
  });

  it("refuses a tool the step wasn't given, without creating an approval or running it", async () => {
    const seen: ChatBody[] = [];
    const { app, id } = await setup(
      { plans: [plan(step(["fs_write"]))], worker: (b) => (b.messages.some((m) => m.role === "tool") ? text("Gave up.") : toolCall("fs_read", { path: "secret.txt" })) },
      { seen },
    );
    await approvePlan(app, id);
    const v = await waitForTaskState(app, id, "done");
    expect(v.toolCalls).toEqual([]);
    const toolMessage = seen.filter(isWorker).flatMap((b) => b.messages).find((m) => m.role === "tool");
    expect(toolMessage?.content).toMatch(/"fs_read" is not available for this step/);
  });

  it("cancels a run that is waiting for approval", async () => {
    const { app, id } = await setup({ plans: [WRITE_PLAN], worker: writeOnce });
    await approvePlan(app, id);
    await waitForTaskState(app, id, "awaiting_tool_approval");
    expect((await postJson(app, `/api/tasks/${id}/cancel`)).status).toBe(204);
    const v = await waitForTaskState(app, id, "cancelled");
    expect(v.subtasks[0]?.state).toBe("cancelled");
  });
});

describe("delegation: limits and failure paths", () => {
  it("retries a failing check once with the error as feedback, then fails the step", async () => {
    const seen: ChatBody[] = [];
    const { app, id } = await setup({ plans: [plan(step(["fs_list"], { kind: "command", argv: ["node", "-e", "process.exit(3)"] }))], worker: () => text("Done.") }, { seen });
    await approvePlan(app, id);
    const v = await waitForTaskState(app, id, "failed");
    expect(v.subtasks[0]).toMatchObject({ state: "failed", attempts: 2 });
    expect(v.task.error).toMatch(/exit code 3/);
    const workers = seen.filter(isWorker);
    expect(workers).toHaveLength(2);
    expect(workers[1]?.messages.at(-1)?.content).toMatch(/did not pass its check/);
  });

  it("re-plans once when the first plan is invalid, telling the model why", async () => {
    const seen: ChatBody[] = [];
    const { app, id } = await setup({ plans: [{ nonsense: true }, plan(step(["fs_list"]))], worker: () => text("ok") }, { seen });
    const v = await waitForTaskState(app, id, "awaiting_plan_approval");
    expect(v.subtasks).toHaveLength(1);
    const planners = seen.filter(isPlanner);
    expect(planners).toHaveLength(2);
    expect(planners[1]?.messages.at(-1)?.content).toMatch(/previous plan was rejected/);
  });

  it.each([
    {
      name: "a worker that never stops calling tools",
      // Different arguments each time, so it is busy rather than stuck.
      worker: (() => {
        let n = 0;
        return () => toolCall("fs_list", { path: "./".repeat(n++) + "." });
      })(),
      report: undefined,
      error: /took 8 actions without finishing/,
      iterations: 8,
    },
    { name: "a worker stuck repeating the same call", worker: () => toolCall("fs_list", { path: "." }), report: undefined, error: /is stuck: it repeated fs_list with the same arguments 3 times/, iterations: 3 },
    { name: "a worker that exceeds the token budget", worker: () => toolCall("fs_list", { path: "." }, 20_001), report: undefined, error: /was too big to finish/ },
    { name: "a step the model reports as blocked", worker: () => text("I can't."), report: { outcome: "blocked" as const, summary: "No access" }, error: /is blocked: No access/ },
  ] as { name: string; worker: () => unknown[]; report: Script["report"]; error: RegExp; iterations?: number }[])("fails the run on $name", async ({ worker, report, error, iterations }) => {
    const seen: ChatBody[] = [];
    const { app, id } = await setup({ plans: [plan(step(["fs_list"]))], worker, ...(report ? { report } : {}) }, { seen });
    await approvePlan(app, id);
    const v = await waitForTaskState(app, id, "failed");
    expect(v.task.error).toMatch(error);
    if (iterations !== undefined) {
      expect(v.subtasks[0]?.iterations).toBe(iterations);
      expect(seen.filter(isWorker)).toHaveLength(iterations);
    }
  });
});

describe("delegation: read-only workspaces", () => {
  it("strips changing tools and command checks from plans, including edited ones", async () => {
    const { app, id } = await setup(
      { plans: [plan(step(["fs_write", "fs_read"], { kind: "command", argv: ["node", "-e", "1"] }))], worker: () => text("ok") },
      { readOnly: true },
    );
    const planned = await waitForTaskState(app, id, "awaiting_plan_approval");
    expect(planned.subtasks[0]).toMatchObject({ tools: ["fs_read"], check: { kind: "none" } });

    const res = await fetch(`${app.url}/api/tasks/${id}/plan`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ plan: plan(step(["shell", "bogus", "fs_list"], { kind: "command", argv: ["calc"] })) }),
    });
    expect(res.status).toBe(200);
    const edited = await taskView(app, id);
    expect(edited.subtasks[0]).toMatchObject({ tools: ["fs_list"], check: { kind: "none" } });
  });
});

describe("workspaces", () => {
  it.each(["relative/path", "C:\\definitely\\not\\here\\12345", "\\\\server\\share"])("rejects %s", async (p) => {
    const { app } = await bootApp();
    expect((await postJson(app, "/api/workspaces", { path: p })).status).toBe(422);
  });

  it("refuses whole drives and the home folder as workspace roots ([SEC-06])", async () => {
    const { app } = await bootApp();
    // A drive root is refused outright ("/" is even shorter than the 3-character path minimum on Linux).
    expect((await postJson(app, "/api/workspaces", { path: path.parse(tmpdir()).root })).status).toBe(422);
    const home = await postJson(app, "/api/workspaces", { path: homedir() });
    expect(home.status).toBe(422);
    expect(((await home.json()) as { message: string }).message).toMatch(/can't be a workspace/);
  });
});

describe("sensitive workspaces", () => {
  it("gates every read on the user and refuses RAG indexing", async () => {
    const ws = tempDir("co-ws-");
    writeFileSync(path.join(ws, "notes.md"), "private notes\n");
    const readOnce = (b: ChatBody) => (b.messages.some((m) => m.role === "tool") ? text("Read it.") : toolCall("fs_read", { path: "notes.md" }));
    const seen: ChatBody[] = [];
    const { app } = await bootApp({ ollama: scripted({ plans: [plan(step(["fs_read"]))], worker: readOnce }, seen) });
    const created = await postJson(app, "/api/workspaces", { path: ws, sensitive: true });
    expect(created.status).toBe(201);
    const wsId = ((await created.json()) as { workspace: { id: string; sensitive: boolean } }).workspace;
    expect(wsId.sensitive).toBe(true);
    expect((await postJson(app, `/api/workspaces/${wsId.id}/index`)).status).toBe(403);

    const id = await startTask(app, wsId.id, "Summarise notes.md");
    await approvePlan(app, id);
    const call = await pendingCall(app, id);
    expect(call).toMatchObject({ name: "fs_read", mutating: false });
    // Nothing from the file has reached the model before approval.
    expect(seen.some((b) => b.messages.some((m) => m.content.includes("private notes")))).toBe(false);
    await decide(app, call.id, { decision: "approve" });
    await waitForTaskState(app, id, "done");
    expect(seen.some((b) => b.messages.some((m) => m.content.includes("private notes")))).toBe(true);
  });
});

describe("snapshots and revert", () => {
  it("restores a non-UTF-8 file byte-for-byte after the run overwrote it", async () => {
    const ws = tempDir("co-ws-");
    const original = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0xc3, 0x28, 0x0a]); // invalid UTF-8 on purpose
    writeFileSync(path.join(ws, "blob.bin"), original);
    const overwrite = (b: ChatBody) => (b.messages.some((m) => m.role === "tool") ? text("Done.") : toolCall("fs_write", { path: "blob.bin", content: "replaced\n" }));
    const { app } = await bootApp({ ollama: scripted({ plans: [plan(step(["fs_write"]))], worker: overwrite }) });
    const id = await startTask(app, await createWorkspace(app, ws), "Overwrite blob.bin");
    await approvePlan(app, id);
    await decide(app, (await pendingCall(app, id)).id, { decision: "approve" });
    await waitForTaskState(app, id, "done");
    expect(readFileSync(path.join(ws, "blob.bin"), "utf8")).toBe("replaced\n");
    expect((await postJson(app, `/api/tasks/${id}/revert`)).status).toBe(200);
    expect(readFileSync(path.join(ws, "blob.bin")).equals(original)).toBe(true);
  });

  it("refuses a change whose target can't be snapshotted, instead of recording it as a new file", async () => {
    const ws = tempDir("co-ws-");
    mkdirSync(path.join(ws, "notes"));
    // Reading a directory fails with EISDIR, not ENOENT: before the fix this was stored as "did not exist",
    // so Revert would have tried to delete it.
    const writeDir = (b: ChatBody) => (b.messages.some((m) => m.role === "tool") ? text("Gave up.") : toolCall("fs_write", { path: "notes", content: "x" }));
    const { app } = await bootApp({ ollama: scripted({ plans: [plan(step(["fs_write"]))], worker: writeDir }) });
    const id = await startTask(app, await createWorkspace(app, ws), "Write notes");
    await approvePlan(app, id);
    await decide(app, (await pendingCall(app, id)).id, { decision: "approve" });
    await expect.poll(async () => (await taskView(app, id)).toolCalls.find((c) => c.status === "failed")?.output ?? "").toMatch(/Couldn't snapshot notes/);
    expect((await taskView(app, id)).canRevert).not.toBe(true); // nothing recorded, so Revert can never delete it
  });
});

describe("cancelling a run that waits for approval", () => {
  it("closes the open gate instead of leaving a decision that can never be made", async () => {
    const { app, id } = await setup({ plans: [WRITE_PLAN], worker: () => toolCall("fs_write", { path: "hello.txt", content: "hi\n" }) });
    await approvePlan(app, id);
    const call = await pendingCall(app, id);
    expect((await postJson(app, `/api/tasks/${id}/cancel`)).status).toBeLessThan(300);
    const v = await waitForTaskState(app, id, "cancelled");
    expect(v.toolCalls.filter((c) => c.status === "pending_approval")).toEqual([]);
    expect(v.toolCalls.find((c) => c.id === call.id)?.status).toBe("denied");
    expect((await decide(app, call.id, { decision: "approve" })).status).toBe(409);
  });
});

describe("plan approval is single-shot", () => {
  it("refuses a second approval (a double-click) instead of starting a second run", async () => {
    const { app, ws, id } = await setup({ plans: [WRITE_PLAN], worker: writeOnce });
    await approvePlan(app, id);
    expect((await postJson(app, `/api/tasks/${id}/approve`)).status).toBe(409);

    // The one real run still reaches its gate and finishes normally.
    const call = await pendingCall(app, id);
    expect((await decide(app, call.id, { decision: "approve" })).status).toBe(204);
    await waitForTaskState(app, id, "done");
    expect(readFileSync(path.join(ws, "hello.txt"), "utf8")).toBe("hi\n");
  });
});

describe("revert", () => {
  const writes = (paths: string[]) => (b: ChatBody) => {
    const n = b.messages.filter((m) => m.role === "tool").length;
    return n < paths.length ? toolCall("fs_write", { path: paths[n], content: `version ${n}\n` }) : text("Done.");
  };

  it("is refused while the run is still working", async () => {
    const { app, ws, id } = await setup({ plans: [plan(step(["fs_write"]))], worker: writes(["a.txt", "b.txt"]) });
    await approvePlan(app, id);
    const first = await pendingCall(app, id);
    await decide(app, first.id, { decision: "approve" });
    await expect.poll(async () => (await pendingCall(app, id)).id).not.toBe(first.id);
    expect((await postJson(app, `/api/tasks/${id}/revert`)).status).toBe(409);
    expect(readFileSync(path.join(ws, "a.txt"), "utf8")).toBe("version 0\n");
  });

  it("restores the file the user pointed the change at, not the one the model named", async () => {
    const { app, ws, id } = await setup({ plans: [plan(step(["fs_write"]))], worker: writes(["model.txt"]) });
    writeFileSync(path.join(ws, "user.txt"), "mine\n");
    await approvePlan(app, id);
    await decide(app, (await pendingCall(app, id)).id, { decision: "edit", args: { path: "user.txt", content: "changed\n" } });
    await waitForTaskState(app, id, "done");
    expect(readFileSync(path.join(ws, "user.txt"), "utf8")).toBe("changed\n");
    expect((await postJson(app, `/api/tasks/${id}/revert`)).status).toBe(200);
    expect(readFileSync(path.join(ws, "user.txt"), "utf8")).toBe("mine\n");
  });

  it("can be tried again after a file couldn't be restored", async () => {
    const { app, ws, id } = await setup({ plans: [plan(step(["fs_write"]))], worker: writes(["a.txt"]) });
    writeFileSync(path.join(ws, "a.txt"), "mine\n");
    await approvePlan(app, id);
    await decide(app, (await pendingCall(app, id)).id, { decision: "approve" });
    await waitForTaskState(app, id, "done");
    rmSync(path.join(ws, "a.txt"));
    mkdirSync(path.join(ws, "a.txt")); // a folder in the way: the rename fails
    expect((await postJson(app, `/api/tasks/${id}/revert`)).status).toBe(409);
    rmSync(path.join(ws, "a.txt"), { recursive: true });
    expect((await postJson(app, `/api/tasks/${id}/revert`)).status).toBe(200);
    expect(readFileSync(path.join(ws, "a.txt"), "utf8")).toBe("mine\n");
  });
});
