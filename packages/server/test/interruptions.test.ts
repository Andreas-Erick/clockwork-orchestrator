import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ChatEvent, ChatRequest, ModelProvider, ReviewRun, Subtask, TaskState } from "@co/core";
import { startApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDelegationService } from "../src/delegation.ts";
import { createEnginesService } from "../src/engines.ts";
import { createLogger } from "../src/log.ts";
import { EngineScheduler } from "../src/scheduler.ts";
import { startStepClock } from "../src/step-clock.ts";
import { openStore } from "../src/store.ts";
import { openTaskStore } from "../src/task-store.ts";
import { createWebClient } from "../src/web-search.ts";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import { CLIENT, endpointsFor, fakeGoogle, finishSignIn } from "./fake-gmail.ts";
import { bootApp, createWorkspace, fakeOllama, getJson, ndjson, onCleanup, postJson, startTask, taskView, tempDir, testSecretStore, waitForTaskState, type FakeRoute } from "./harness.ts";

const silent = createLogger({ level: "error", domain: "test", write: () => undefined });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CAPS = { tools: true, thinking: false, structuredOutput: "json_schema", ctxControl: true, loadUnload: false, vramIntrospection: false, streamingToolDeltas: "whole", minP: false, pull: false } as const;

interface Step {
  readonly goal: string;
  readonly tools: string[];
  readonly check: { readonly kind: "none" };
  readonly dependsOn?: number[];
}

/** A scripted engine for the delegation service itself. `work` answers a step's turns. */
function scriptedProvider(steps: Step[], work: (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>): ModelProvider {
  const say = async function* (text: string): AsyncIterable<ChatEvent> {
    yield { type: "text", delta: text };
    yield { type: "done", reason: "stop" };
  };
  return {
    id: "ollama",
    label: "Scripted",
    baseUrl: "http://127.0.0.1:1",
    detect: async () => ({ reachable: true, version: "test", warnings: [] }),
    listModels: async () => [],
    capabilities: () => CAPS,
    chat(req: ChatRequest, signal: AbortSignal) {
      const format = JSON.stringify(req.format ?? {});
      if (format.includes('"subtasks"')) return say(JSON.stringify({ reasoning: "r", subtasks: steps }));
      if (format.includes('"outcome"')) return say(JSON.stringify({ reasoning: "r", outcome: "completed", summary: "ok" }));
      return work(req, signal);
    },
  };
}

async function service(steps: Step[], work: (req: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>, opts: { stepTimeoutMs?: number; slots?: number } = {}) {
  const store = openStore(":memory:");
  const tasks = openTaskStore(store.database);
  const scheduler = new EngineScheduler(1);
  const provider = scriptedProvider(steps, work);
  const engines = createEnginesService({ providers: new Map([["ollama" as const, provider]]), scheduler, gpu: async () => null, pendingGates: () => 0, log: silent });
  const ended: TaskState[] = [];
  const delegation = createDelegationService({
    tasks,
    engines,
    scheduler,
    log: silent,
    onApprovalsChanged: () => undefined,
    onEnded: (id) => ended.push(tasks.getTask(id)!.state),
    parallelSlots: () => opts.slots ?? 1,
    web: createWebClient({ braveKey: () => null }),
    ...(opts.stepTimeoutMs ? { stepTimeoutMs: opts.stepTimeoutMs } : {}),
  });
  onCleanup(() => {
    delegation.dispose();
    engines.dispose();
    store.close();
  });
  const workspace = tasks.createWorkspace({ name: "w", path: tempDir("co-int-"), readOnly: false });
  const task = delegation.createTask({ goal: "Do the work", workspace, provider: "ollama", model: "m", webResearch: true });
  await vi.waitUntil(() => tasks.getTask(task.id)!.state === "awaiting_plan_approval", 5_000);
  delegation.approvePlan(task.id);
  const pending = async () => {
    await vi.waitUntil(() => tasks.listToolCalls(task.id).some((c) => c.status === "pending_approval"), 5_000);
    return tasks.listToolCalls(task.id).find((c) => c.status === "pending_approval")!;
  };
  return { tasks, delegation, id: task.id, ended, pending, state: () => tasks.getTask(task.id)! };
}

const toolCall = async function* (name: string, args: Record<string, unknown>): AsyncIterable<ChatEvent> {
  yield { type: "toolCall", call: { id: "c1", name, arguments: args } };
  yield { type: "done", reason: "stop" };
};
const reply = async function* (text: string): AsyncIterable<ChatEvent> {
  yield { type: "text", delta: text };
  yield { type: "done", reason: "stop" };
};
const answered = (req: ChatRequest) => req.messages.some((m) => m.role === "tool");
const WRITE: Step = { goal: "Write notes", tools: ["fs_write"], check: { kind: "none" } };

describe("a step's working time", () => {
  it("stands still while the step waits for the user", () => {
    vi.useFakeTimers();
    try {
      const clock = startStepClock(1_000);
      vi.advanceTimersByTime(600);
      clock.pause();
      vi.advanceTimersByTime(3_600_000);
      expect(clock.signal.aborted).toBe(false);
      clock.resume();
      vi.advanceTimersByTime(399);
      expect(clock.signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(clock.signal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an approval open past the step's time limit, and still runs what is approved", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const t = await service([WRITE], (req) => (answered(req) ? reply("Done.") : toolCall("fs_write", { path: "n.txt", content: "hi" })), { stepTimeoutMs: 60_000 });
      const call = await t.pending();
      vi.advanceTimersByTime(3_600_000);
      expect(t.state().state).toBe("awaiting_tool_approval");
      await t.delegation.decide(call.id, { decision: "approve" });
      await vi.waitUntil(() => t.ended.length > 0, 5_000);
      expect(t.ended).toEqual(["done"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails a step that works too long, says so, and tells the user it ended", async () => {
    const never = async function* (_req: ChatRequest, signal: AbortSignal): AsyncIterable<ChatEvent> {
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    };
    const t = await service([WRITE], never, { stepTimeoutMs: 200 });
    await vi.waitUntil(() => t.ended.length > 0, 5_000);
    expect(t.state()).toMatchObject({ state: "failed", error: expect.stringContaining("without finishing") });
    expect(t.tasks.listSubtasks(t.id).map((s: Subtask) => s.state)).toEqual(["timed_out"]);
  });
});

describe("steps side by side", () => {
  it("one waiting for approval doesn't fail the run when another finishes", async () => {
    const steps: Step[] = [
      { goal: "Search the web", tools: ["web_search"], check: { kind: "none" }, dependsOn: [] },
      { goal: "Look at the folder", tools: ["fs_list"], check: { kind: "none" }, dependsOn: [] },
    ];
    const work = async function* (req: ChatRequest): AsyncIterable<ChatEvent> {
      const asksWeb = /Search the web/.test(req.messages[1]!.content.split("Tools allowed")[0]!.split("Your step").at(-1)!);
      if (asksWeb && !answered(req)) return yield* toolCall("web_search", { query: "four day week" });
      await sleep(100);
      yield* reply("Done.");
    };
    const t = await service(steps, work, { slots: 2 });
    const call = await t.pending();
    await vi.waitUntil(() => t.tasks.listSubtasks(t.id)[1]!.state === "succeeded", 5_000);
    expect(t.state().state).toBe("awaiting_tool_approval");
    await t.delegation.decide(call.id, { decision: "deny" });
    await vi.waitUntil(() => t.ended.length > 0, 5_000);
    expect(t.ended).toEqual(["done"]);
  });
});

describe("closing the app between plan and approval", () => {
  async function planned(opts: { toolGone?: boolean } = {}) {
    const dir = tempDir("co-mcp-");
    const tools = path.join(dir, "tools.json");
    writeFileSync(tools, JSON.stringify([{ name: "lookup_ticket", description: "Fetch a ticket", inputSchema: { type: "object", properties: { id: { type: "string" } } } }]));
    writeFileSync(path.join(dir, "log"), "");
    const chat: FakeRoute = (_req, raw, res) => {
      const body = JSON.parse(raw) as { format?: { properties?: object }; messages: { role: string; content: string }[] };
      const props = body.format?.properties ?? {};
      const say = (message: object) => void res.end(ndjson([{ message }, { done: true, eval_count: 5 }]));
      const step = { goal: "Look up ticket 7", tools: ["mcp__tix__lookup_ticket"], check: { kind: "none" } };
      if ("subtasks" in props) return say({ content: JSON.stringify({ reasoning: "r", subtasks: [step] }) });
      if ("outcome" in props) return say({ content: JSON.stringify({ reasoning: "r", outcome: "completed", summary: "ok" }) });
      say(body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { tool_calls: [{ function: { name: "mcp__tix__lookup_ticket", arguments: { id: "7" } } }] });
    };
    const ollama = await startFakeServer(fakeOllama({ chat }));
    onCleanup(ollama.close);
    const dataDir = tempDir("co-restart-");
    const dead = "http://127.0.0.1:1";
    const env = { CO_PORT: "0", CO_DATA_DIR: dataDir, OLLAMA_MODELS: dataDir, CO_OLLAMA_URL: ollama.url, CO_LLAMACPP_URL: dead, CO_LMSTUDIO_URL: dead, CO_OPENAI_COMPAT_URL: dead };
    const host = { gpu: async () => null, listenProbe: async () => [], launchers: {}, spawner: () => undefined, secretStore: testSecretStore };
    const start = () => startApp(loadConfig(env, process.cwd()), silent, env, host);
    const one = await start();
    const args = [path.join(import.meta.dirname, "fake-mcp-stdio.ts"), "modern", tools, path.join(dir, "log")];
    expect((await postJson(one, "/api/mcp/servers", { name: "tix", transport: "stdio", command: process.execPath, args })).status).toBe(201);
    const id = await startTask(one, await createWorkspace(one, tempDir("co-ws-")), "Look up ticket 7 with lookup_ticket");
    await waitForTaskState(one, id, "awaiting_plan_approval");
    await one.close();
    if (opts.toolGone) writeFileSync(tools, "[]");
    const two = await start();
    onCleanup(() => two.close());
    return { app: two, id };
  }

  it("still has the extra tools the plan was made with", async () => {
    const { app, id } = await planned();
    expect((await postJson(app, `/api/tasks/${id}/approve`)).status).toBe(204);
    const v = await waitForTaskState(app, id, "awaiting_tool_approval");
    expect(v.toolCalls.map((c) => c.name)).toEqual(["mcp__tix__lookup_ticket"]);
  });

  it("fails and names the tool when it is gone, instead of reporting success without it", async () => {
    const { app, id } = await planned({ toolGone: true });
    await postJson(app, `/api/tasks/${id}/approve`);
    const v = await waitForTaskState(app, id, "failed");
    expect(v.task.error).toContain("mcp__tix__lookup_ticket");
  });
});

describe("Gmail answering slowly", () => {
  it("keeps a proposal in the review while it is being saved, and refuses a second answer", async () => {
    const g = await fakeGoogle();
    const draft = { replyTo: "msg00001", to: ["alice@example.com"], subject: "Re: Lunch", body: "Noon works." };
    const ollama = fakeOllama({
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as { format?: { properties?: object }; messages: { role: string }[] };
        const props = body.format?.properties ?? {};
        const say = (message: object) => void res.end(ndjson([{ message }, { done: true, eval_count: 5 }]));
        if ("subtasks" in props) return say({ content: JSON.stringify({ reasoning: "r", subtasks: [{ goal: "Answer", tools: ["gmail_draft"], check: { kind: "none" } }] }) });
        if ("outcome" in props) return say({ content: JSON.stringify({ reasoning: "r", outcome: "completed", summary: "ok" }) });
        say(body.messages.some((m) => m.role === "tool") ? { content: "Done." } : { tool_calls: [{ function: { name: "gmail_draft", arguments: draft } }] });
      },
    });
    const { app } = await bootApp({ host: { gmailEndpoints: endpointsFor(g) }, ollama });
    await finishSignIn(g, ((await (await postJson(app, "/api/gmail/connect", CLIENT)).json()) as { authUrl: string }).authUrl);
    const workspaceId = await createWorkspace(app, tempDir("co-ws-"));
    const made = await postJson(app, "/api/schedules", { goal: "Answer my mail", workspaceId, provider: "ollama", model: "m", time: "08:00", days: [1], startWithoutAsking: true });
    const { schedule } = (await made.json()) as { schedule: { id: string } };
    const { task } = (await (await postJson(app, `/api/schedules/${schedule.id}/run`)).json()) as { task: { id: string } };
    await waitForTaskState(app, task.id, "done");
    const inReview = async () => (await getJson<{ runs: ReviewRun[] }>(app, "/api/review")).runs.flatMap((r) => r.items);
    const [item] = await inReview();

    let open!: () => void;
    g.apiGate = new Promise((r) => (open = r));
    const answer = { decision: "edit", args: { ...draft, body: "My careful rewrite." } };
    const saving = postJson(app, `/api/tool-calls/${item!.id}/decision`, answer);
    await vi.waitUntil(async () => (await taskView(app, task.id)).toolCalls[0]!.status === "running", 5_000);
    expect((await inReview()).map((c) => c.id)).toEqual([item!.id]);
    expect((await postJson(app, `/api/tool-calls/${item!.id}/decision`, answer)).status).toBe(409);
    open();
    expect((await saving).status).toBe(204);
    expect(await inReview()).toEqual([]);
  });

  it("finishes a sign-in whose browser tab was closed early", async () => {
    const g = await fakeGoogle();
    const { app } = await bootApp({ host: { gmailEndpoints: endpointsFor(g) } });
    const { authUrl } = (await (await postJson(app, "/api/gmail/connect", CLIENT)).json()) as { authUrl: string };
    let open!: () => void;
    g.signInGate = new Promise((r) => (open = r));
    const tab = new AbortController();
    const auth = new URL(authUrl);
    g.challenge = auth.searchParams.get("code_challenge");
    const back = new URL(auth.searchParams.get("redirect_uri")!);
    back.searchParams.set("state", auth.searchParams.get("state")!);
    back.searchParams.set("code", "good-code");
    const page = fetch(back, { signal: tab.signal }).catch(() => null);
    await sleep(200);
    tab.abort();
    await page;
    open();
    const status = () => getJson<{ accounts: { state: string }[]; pending: boolean }>(app, "/api/gmail");
    await vi.waitUntil(async () => (await status()).accounts.length === 1, 5_000);
    await vi.waitFor(async () => expect((await status()).pending).toBe(false), 2_000);
  });
});
