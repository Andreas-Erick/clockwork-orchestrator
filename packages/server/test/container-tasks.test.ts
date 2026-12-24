import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { containerProblemText, type ToolCallRecord } from "@co/core";
import type { App } from "../src/app.ts";
import { PLANNER_ROLE_LINES, buildPlannerSystem } from "../src/delegation.ts";
import { toolCatalog, toolSpec } from "../src/tools.ts";
import { fakeDocker, type FakeDocker, type FakeDockerState } from "./fake-docker.ts";
import { JSON_HEADERS, bootApp, createWorkspace, fakeOllama, ndjson, postJson, startTask, taskView, tempDir, waitForTaskState } from "./harness.ts";

interface ChatBody {
  format?: { properties?: Record<string, unknown> };
  messages: { role: string; content: string }[];
  tools?: { function: { name: string; description: string } }[];
}

/** Makes `marker.txt` in the folder when it runs on the PC. The stand-in for Docker never runs it. */
const COMMAND = [process.execPath, "-e", "require('fs').writeFileSync('marker.txt', 'x')"];

interface Setup {
  app: App;
  id: string;
  ws: string;
  folder: string;
  docker: FakeDocker;
  seen: ChatBody[];
  ranOnPc: () => boolean;
}

/** A task whose only step runs COMMAND, or has it as its check, in a folder that uses containers unless told otherwise. */
async function setup(opts: { as: "step" | "check"; container?: "node" | null; docker?: Partial<FakeDockerState>; args?: Record<string, unknown>; approve?: boolean }): Promise<Setup> {
  const seen: ChatBody[] = [];
  const subtask =
    opts.as === "step"
      ? { goal: "Run it", tools: ["shell"], check: { kind: "none" } }
      : { goal: "Look around", tools: ["fs_list"], check: { kind: "command", argv: COMMAND } };
  const ollama = fakeOllama({
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as ChatBody;
      seen.push(body);
      const props = body.format?.properties ?? {};
      const say = (content: string) => res.end(ndjson([{ message: { content } }, { done: true, eval_count: 5 }]));
      if ("subtasks" in props) return say(JSON.stringify({ reasoning: "Plan.", subtasks: [subtask] }));
      if ("outcome" in props) return say(JSON.stringify({ reasoning: "ok", outcome: "completed", summary: "Done" }));
      if (opts.as === "check" || body.messages.some((m) => m.role === "tool")) return say("Finished.");
      res.end(ndjson([{ message: { tool_calls: [{ function: { name: "shell", arguments: { argv: COMMAND, ...opts.args } } }] } }, { done: true, eval_count: 5 }]));
    },
  });
  const docker = fakeDocker(tempDir("co-docker-"), opts.docker);
  const folder = tempDir("co-ws-");
  const { app } = await bootApp({ ollama, host: { docker: docker.program } });
  const ws = await createWorkspace(app, folder);
  const container = opts.container === undefined ? "node" : opts.container;
  if (container) await fetch(`${app.url}/api/workspaces/${ws}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ container }) });
  const id = await startTask(app, ws);
  await waitForTaskState(app, id, "awaiting_plan_approval");
  if (opts.approve !== false) expect((await postJson(app, `/api/tasks/${id}/approve`)).status).toBe(204);
  return { app, id, ws, folder, docker, seen, ranOnPc: () => existsSync(path.join(folder, "marker.txt")) };
}

async function card(s: Setup): Promise<ToolCallRecord> {
  const v = await waitForTaskState(s.app, s.id, "awaiting_tool_approval");
  return v.toolCalls.find((c) => c.status === "pending_approval")!;
}
const decide = (s: Setup, callId: string, body: unknown) => postJson(s.app, `/api/tool-calls/${callId}/decision`, body);
const isOffline = (run: string[]) => run[run.indexOf("--network") + 1] === "none";

describe("a command in a container folder", () => {
  it("runs in the container, without internet, after approval", async () => {
    const s = await setup({ as: "step" });
    const call = await card(s);
    expect(call.preview).toMatchObject({ kind: "command", container: { environment: "node", internet: false, problem: null } });
    expect(s.docker.runs()).toEqual([]);
    expect((await decide(s, call.id, { decision: "approve" })).status).toBe(204);
    const done = await waitForTaskState(s.app, s.id, "done");
    expect(done.toolCalls[0]!.output).toContain("ran in the container");
    expect(s.docker.runs()).toHaveLength(1);
    expect(s.docker.runs()[0]!.slice(-3)).toEqual(COMMAND);
    expect(isOffline(s.docker.runs()[0]!)).toBe(true);
    expect(s.ranOnPc()).toBe(false);
  });

  it("gets internet when the user allows it on the card", async () => {
    const s = await setup({ as: "step" });
    await decide(s, (await card(s)).id, { decision: "edit", args: { argv: COMMAND, internet: true } });
    const done = await waitForTaskState(s.app, s.id, "done");
    expect(done.toolCalls[0]!.preview).toMatchObject({ container: { internet: true } });
    expect(s.docker.runs()[0]).not.toContain("--network");
  });

  it("shows on the card when the model asks for internet", async () => {
    const s = await setup({ as: "step", args: { internet: true } });
    expect((await card(s)).preview).toMatchObject({ container: { internet: true } });
    expect(s.docker.runs()).toEqual([]);
  });

  it.each([{ decision: "approve" }, { decision: "edit", args: { argv: COMMAND } }])("waits on its card while Docker is off ($decision)", async (decision) => {
    const s = await setup({ as: "step" });
    const call = await card(s);
    // Docker stops while the user is looking at the card.
    s.docker.set({ running: false });
    const refused = await decide(s, call.id, decision);
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain(containerProblemText("not_running"));
    const waiting = (await taskView(s.app, s.id)).toolCalls[0]!;
    expect(waiting.status).toBe("pending_approval");
    expect(waiting.preview).toMatchObject({ container: { problem: "not_running" } });
    expect(s.docker.runs()).toEqual([]);

    s.docker.set({ running: true });
    expect((await decide(s, call.id, decision)).status).toBe(204);
    await waitForTaskState(s.app, s.id, "done");
    expect(s.docker.runs()).toHaveLength(1);
    expect(s.ranOnPc()).toBe(false);
  });

  it("can be cancelled while the app is still asking Docker", async () => {
    const s = await setup({ as: "step", docker: { holdInfo: true } });
    await vi.waitFor(() => expect(s.docker.calls().some((c) => c[0] === "info")).toBe(true), { timeout: 5_000 });
    expect((await postJson(s.app, `/api/tasks/${s.id}/cancel`)).status).toBe(204);
    s.docker.set({ holdInfo: false });
    const v = await waitForTaskState(s.app, s.id, "cancelled");
    expect(v.toolCalls.filter((c) => c.status === "pending_approval")).toEqual([]);
    expect(s.docker.runs()).toEqual([]);
  });

  it("can be denied while Docker is off", async () => {
    const s = await setup({ as: "step", docker: { running: false } });
    expect((await decide(s, (await card(s)).id, { decision: "deny" })).status).toBe(204);
    await waitForTaskState(s.app, s.id, "done");
    expect(s.docker.runs()).toEqual([]);
  });
});

describe("a check command in a container folder", () => {
  it("runs in the container without internet and without a card", async () => {
    const s = await setup({ as: "check" });
    const done = await waitForTaskState(s.app, s.id, "done");
    expect(done.toolCalls).toEqual([]);
    expect(isOffline(s.docker.runs()[0]!)).toBe(true);
    expect(s.ranOnPc()).toBe(false);
  });

  it("waits on a card while Docker is off, then finishes the task", async () => {
    const s = await setup({ as: "check", docker: { running: false } });
    const call = await card(s);
    expect(call.preview).toMatchObject({ kind: "command", argv: COMMAND, container: { internet: false, problem: "not_running" } });
    expect((await decide(s, call.id, { decision: "approve" })).status).toBe(409);
    s.docker.set({ running: true });
    expect((await decide(s, call.id, { decision: "approve" })).status).toBe(204);
    const done = await waitForTaskState(s.app, s.id, "done");
    expect(done.toolCalls[0]).toMatchObject({ status: "done" });
    expect(isOffline(s.docker.runs()[0]!)).toBe(true);
    expect(s.ranOnPc()).toBe(false);
  });

  it("fails the step when the user denies it, without asking again", async () => {
    const s = await setup({ as: "check", docker: { running: false } });
    await decide(s, (await card(s)).id, { decision: "deny" });
    const failed = await waitForTaskState(s.app, s.id, "failed");
    expect(failed.task.error).toContain("You chose not to run the check command.");
    expect(failed.toolCalls).toHaveLength(1);
    expect(s.ranOnPc()).toBe(false);
  });

  it("keeps the command the user corrected when the step is tried again", async () => {
    const s = await setup({ as: "check", docker: { running: false } });
    const call = await card(s);
    s.docker.set({ running: true, run: { output: "still failing", exitCode: 1 } });
    await decide(s, call.id, { decision: "edit", args: { argv: ["npm", "run", "corrected"], internet: true } });
    const failed = await waitForTaskState(s.app, s.id, "failed");
    expect(failed.task.error).toContain("npm run corrected");
    expect(s.docker.runs().map((r) => [r.slice(-3), r.includes("--network")])).toEqual([
      [["npm", "run", "corrected"], false],
      [["npm", "run", "corrected"], false],
    ]);
  });

  it("reports a failing check from the container", async () => {
    const s = await setup({ as: "check", docker: { run: { output: "1 test failed", exitCode: 1 } } });
    expect((await waitForTaskState(s.app, s.id, "failed")).task.error).toContain("1 test failed");
  });
});

describe("a folder without a container", () => {
  it("runs commands and checks on the PC and never calls Docker", async () => {
    const s = await setup({ as: "step", container: null });
    const call = await card(s);
    expect(call.preview).not.toHaveProperty("container");
    await decide(s, call.id, { decision: "approve" });
    await waitForTaskState(s.app, s.id, "done");
    expect(s.ranOnPc()).toBe(true);
    const c = await setup({ as: "check", container: null });
    await waitForTaskState(c.app, c.id, "done");
    expect(c.ranOnPc()).toBe(true);
    expect([...s.docker.calls(), ...c.docker.calls()]).toEqual([]);
  });

  it("tells the model exactly what it did before", () => {
    const system = buildPlannerSystem({ workspacePath: "C:\\w", readOnly: false, toolCatalog: toolCatalog(false) });
    expect(system).toContain(PLANNER_ROLE_LINES.join("\n"));
    expect(system).not.toContain("Linux");
    expect(toolSpec("shell").description).toContain('["cmd", "/c", "npm", ...]');
    expect(Object.keys(toolSpec("shell").parameters["properties"] as object)).toEqual(["argv"]);
  });
});

describe("changing where commands run", () => {
  it.each([
    { from: "node" as const, to: null },
    { from: null, to: "node" as const },
  ])("waits until a plan written for the old place is run or cancelled ($from to $to)", async ({ from, to }) => {
    const s = await setup({ as: "check", container: from, approve: false });
    const change = () => fetch(`${s.app.url}/api/workspaces/${s.ws}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify({ container: to }) });
    const refused = await change();
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("A plan for this folder is waiting");
    expect((await taskView(s.app, s.id)).container ?? null).toBe(from);
    expect((await postJson(s.app, `/api/tasks/${s.id}/cancel`)).status).toBe(204);
    expect((await change()).status).toBe(200);
  });
});

describe("what the plan review can say", () => {
  it("knows the folder's container, and nothing for a folder without one", async () => {
    const s = await setup({ as: "step" });
    expect((await taskView(s.app, s.id)).container).toBe("node");
    const pc = await setup({ as: "step", container: null });
    expect(await taskView(pc.app, pc.id)).not.toHaveProperty("container");
  });
});

describe("what the models are told about a container folder", () => {
  it("describes Linux and leaves out the Windows advice", async () => {
    const s = await setup({ as: "step" });
    await card(s);
    const planner = s.seen.find((b) => "subtasks" in (b.format?.properties ?? {}))!.messages[0]!.content;
    const worker = s.seen.find((b) => b.tools)!.tools!.find((t) => t.function.name === "shell")!;
    for (const text of [planner, worker.function.description]) {
      expect(text).toContain("Linux");
      expect(text).toContain("Node 24");
      expect(text).not.toContain('"cmd"');
    }
    expect(JSON.stringify(worker)).toContain('"internet"');
    expect(toolSpec("shell", "python").description).toContain("Python 3");
  });
});

describe("the whole app", () => {
  it("has removed a running container by the time it has closed", async () => {
    const s = await setup({ as: "step", docker: { run: { output: "", exitCode: 0, hang: true } } });
    await decide(s, (await card(s)).id, { decision: "approve" });
    await vi.waitFor(() => expect(s.docker.runs()).toHaveLength(1), { timeout: 5_000 });
    await s.app.close();
    expect(s.docker.calls().some((c) => c[0] === "rm" && c[1] === "-f")).toBe(true);
  });

  it("marks its containers as its own, apart from another copy of the app", async () => {
    const labels = [];
    for (let i = 0; i < 2; i++) {
      const s = await setup({ as: "step" });
      await decide(s, (await card(s)).id, { decision: "approve" });
      await waitForTaskState(s.app, s.id, "done");
      const args = s.docker.runs()[0]!;
      labels.push(args[args.indexOf("--label") + 1]);
    }
    expect(labels[0]).not.toBe(labels[1]);
  });
});
