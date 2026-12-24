import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Notice, OutcomesReply, ReviewRun, Schedule, TaskId, TaskView } from "@co/core";
import type { App } from "../src/app.ts";
import { createLogger } from "../src/log.ts";
import { loadConfig } from "../src/config.ts";
import { startApp } from "../src/app.ts";
import { openScheduleStore } from "../src/schedule-store.ts";
import { JSON_HEADERS, bootApp, createWorkspace, fakeOllama, getJson, ndjson, onCleanup, postJson, taskView, tempDir, testSecretStore, waitForTaskState } from "./harness.ts";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import { CLIENT, endpointsFor, fakeGoogle, finishSignIn, type FakeGoogle } from "./fake-gmail.ts";

const REPLY = { replyTo: "msg00001", to: ["alice@example.com"], subject: "Re: Lunch", body: "Noon works." };
const LABEL = { ids: ["msg00002"], remove: ["INBOX"] };

type Call = { name: string; arguments: object };

/** Plans one step, then makes `calls` one after another and finishes. `outcome` decides how the step ends. */
function triageModel(calls: Call[], opts: { outcome?: "completed" | "blocked"; toolReplies?: string[] } = {}) {
  return fakeOllama({
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as { format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[] };
      const props = body.format?.properties ?? {};
      const say = (message: object) => void res.end(ndjson([{ message }, { done: true, eval_count: 5 }]));
      if ("subtasks" in props) return say({ content: JSON.stringify({ reasoning: "r", subtasks: [{ goal: "Sort the mail", tools: ["gmail_search", "gmail_label", "gmail_draft"], check: { kind: "none" } }] }) });
      if ("outcome" in props) return say({ content: JSON.stringify({ reasoning: "r", outcome: opts.outcome ?? "completed", summary: "Sorted." }) });
      const answers = body.messages.filter((m) => m.role === "tool");
      if (answers.length) opts.toolReplies?.push(answers.at(-1)!.content);
      const next = calls[answers.length];
      say(next ? { tool_calls: [{ function: next }] } : { content: "Done." });
    },
  });
}

const ALL: Call[] = [
  { name: "gmail_search", arguments: { query: "in:inbox" } },
  { name: "gmail_label", arguments: LABEL },
  { name: "gmail_draft", arguments: REPLY },
];

const mailbox = (g: FakeGoogle, what: string) => g.calls.filter((c) => c.method === "POST" && c.url.endsWith(what));
const review = async (app: App): Promise<ReviewRun[]> => (await getJson<{ runs: ReviewRun[] }>(app, "/api/review")).runs;
const decide = (app: App, id: string, body: object) => postJson(app, `/api/tool-calls/${id}/decision`, body);

async function morning(opts: { calls?: Call[]; outcome?: "completed" | "blocked"; sensitive?: boolean; toolReplies?: string[] } = {}) {
  const g = await fakeGoogle();
  const notices: Notice[] = [];
  const { app, dataDir } = await bootApp({ host: { gmailEndpoints: endpointsFor(g), onNotice: (n) => notices.push(n) }, ollama: triageModel(opts.calls ?? ALL, opts) });
  await finishSignIn(g, ((await (await postJson(app, "/api/gmail/connect", CLIENT)).json()) as { authUrl: string }).authUrl);
  const created = await postJson(app, "/api/workspaces", { path: tempDir("co-review-ws-"), sensitive: opts.sensitive ?? false });
  const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
  const made = await postJson(app, "/api/schedules", { goal: "Sort my inbox", workspaceId, provider: "ollama", model: "m", time: "08:00", days: [1], startWithoutAsking: true });
  const { schedule } = (await made.json()) as { schedule: Schedule };
  const run = async (): Promise<string> => ((await (await postJson(app, `/api/schedules/${schedule.id}/run`)).json()) as { task: { id: string } }).task.id;
  return { g, app, dataDir, notices, workspaceId, schedule, run };
}

const item = (run: ReviewRun, name: string) => run.items.find((c) => c.name === name)!;

describe("a scheduled run's label changes and drafts (ADR-0030)", () => {
  it("finishes without stopping, touches nothing in the mailbox, and keeps both proposals for one review", async () => {
    const toolReplies: string[] = [];
    const { g, app, notices, run } = await morning({ toolReplies });
    const id = await run();
    const view = await waitForTaskState(app, id, "done");
    expect(view.toolCalls.map((c) => [c.name, c.status])).toEqual([["gmail_search", "done"], ["gmail_label", "set_aside"], ["gmail_draft", "set_aside"]]);
    expect(mailbox(g, "batchModify")).toEqual([]);
    expect(mailbox(g, "drafts")).toEqual([]);
    // The model is told the truth: saved for review, not done.
    expect(toolReplies.some((t) => t.includes("isn't in the mailbox yet"))).toBe(true);

    const [r] = await review(app);
    expect(r!.task).toMatchObject({ id, toReview: 2 });
    expect(r!.items.map((c) => c.name)).toEqual(["gmail_label", "gmail_draft"]);
    expect(r!.emails.map((m) => m.id).sort()).toEqual(["msg00001", "msg00002"]);
    expect([...r!.handled].sort()).toEqual(["msg00001", "msg00002"]);
    // What other people wrote before each proposal stays visible beside it.
    expect(Object.keys(r!.outside).sort()).toEqual(r!.items.map((c) => c.id).sort());
    // One notice, counts only: it can show on a locked screen.
    await expect.poll(() => notices).toEqual([{ taskId: id, title: "Ready for your review", body: "“Sort my inbox” 1 draft and 1 label change to review." }]);
    expect(JSON.stringify(notices)).not.toMatch(/Alice|Lunch|Receipt/);
  });

  it("makes each change only when the user approves it, with their edits, and once", async () => {
    const { g, app, run } = await morning();
    const id = await run();
    await waitForTaskState(app, id, "done");
    const [r] = await review(app);
    const [first, second] = await Promise.all([decide(app, item(r!, "gmail_label").id, { decision: "approve" }), decide(app, item(r!, "gmail_label").id, { decision: "approve" })]);
    expect([first.status, second.status].sort()).toEqual([204, 409]);
    expect(mailbox(g, "batchModify").map((c) => JSON.parse(c.body))).toEqual([{ ids: ["msg00002"], addLabelIds: [], removeLabelIds: ["INBOX"] }]);

    expect((await decide(app, item(r!, "gmail_draft").id, { decision: "edit", args: { ...REPLY, body: "One o'clock is better." } })).status).toBe(204);
    const raw = (JSON.parse(mailbox(g, "drafts")[0]!.body) as { message: { raw: string; threadId: string } }).message;
    expect(raw.threadId).toBe("thr00001");
    expect(Buffer.from(raw.raw, "base64url").toString("utf8")).toContain(Buffer.from("One o'clock is better.").toString("base64"));
    expect(await review(app)).toEqual([]);
    expect((await taskView(app, id)).toolCalls.at(-1)).toMatchObject({ status: "done", editedByUser: true });
  });

  it("tells the user once when a newer message arrived in the conversation, before the reply is saved", async () => {
    const { g, app, run } = await morning();
    await waitForTaskState(app, await run(), "done");
    const draft = item((await review(app))[0]!, "gmail_draft");
    g.arrived["thr00001"] = [
      { id: "msg00009", threadId: "thr00001", labelIds: ["INBOX"], internalDate: String(Date.UTC(2026, 11, 11, 9, 0)), payload: { headers: [{ name: "From", value: "Alice <alice@example.com>" }] } },
      { id: "msg00010", threadId: "thr00001", labelIds: ["DRAFT"], internalDate: String(Date.UTC(2026, 11, 12, 9, 0)), payload: { headers: [{ name: "From", value: "me@example.com" }] } },
    ];
    const refused = await decide(app, draft.id, { decision: "approve" });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("A newer message arrived");
    expect(mailbox(g, "drafts")).toEqual([]);
    expect(item((await review(app))[0]!, "gmail_draft").preview).toMatchObject({ newer: { id: "msg00009" }, body: "Noon works." });
    // Having seen it, the user can still save the reply.
    expect((await decide(app, draft.id, { decision: "approve" })).status).toBe(204);
    expect(mailbox(g, "drafts")).toHaveLength(1);
  });

  it("keeps a proposal when Gmail refuses it, and forgets one the user dismisses", async () => {
    const { g, app, run } = await morning();
    await waitForTaskState(app, await run(), "done");
    const label = item((await review(app))[0]!, "gmail_label");
    g.failNext.push(500, 500, 500);
    expect((await decide(app, label.id, { decision: "approve" })).status).toBeGreaterThanOrEqual(400);
    g.failNext.length = 0;
    expect(item((await review(app))[0]!, "gmail_label").status).toBe("set_aside");
    expect((await decide(app, label.id, { decision: "deny" })).status).toBe(204);
    expect((await review(app))[0]!.items.map((c) => c.name)).toEqual(["gmail_draft"]);
    expect(mailbox(g, "batchModify")).toEqual([]);
  });

  it("doesn't propose the same thing again the next day while the first is undecided", async () => {
    const { app, run } = await morning();
    await waitForTaskState(app, await run(), "done");
    await waitForTaskState(app, await run(), "done"); // an undecided review doesn't block the next run
    const runs = await review(app);
    expect(runs.flatMap((r) => r.items)).toHaveLength(2);
  });

  it("keeps what a failed run had already proposed", async () => {
    const { app, run, notices } = await morning({ outcome: "blocked" });
    await waitForTaskState(app, await run(), "failed", 15_000);
    const [r] = await review(app);
    expect(r!.items.length).toBeGreaterThan(0);
    expect(r!.error).not.toBeNull();
    await expect.poll(() => notices.map((n) => n.title)).toEqual(["A task failed"]);
  });

  it("still waits at every step in a sensitive folder", async () => {
    const { app, run } = await morning({ sensitive: true });
    const gated = await waitForTaskState(app, await run(), "awaiting_tool_approval");
    expect(gated.toolCalls.some((c) => c.status === "set_aside")).toBe(false);
    expect(await review(app)).toEqual([]);
  });

  it("keeps no list of the emails a run saw in a sensitive folder, nor what it proposed when the app closes", async () => {
    const { app, dataDir, run } = await morning({ sensitive: true });
    const id = await run();
    for (const name of ["gmail_search", "gmail_label"]) {
      await expect.poll(async () => (await taskView(app, id)).toolCalls.find((c) => c.status === "pending_approval")?.name).toBe(name);
      const gate = (await taskView(app, id)).toolCalls.find((c) => c.status === "pending_approval")!;
      expect(gate.name).toBe(name);
      if (name === "gmail_search") await decide(app, gate.id, { decision: "approve" });
    }
    await app.close();
    const db = new DatabaseSync(path.join(dataDir, "clockwork.db"));
    expect(db.prepare("SELECT COUNT(*) AS n FROM run_emails").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT status FROM tool_calls WHERE name = 'gmail_label'").all()).toEqual([{ status: "denied" }]);
    db.close();
  });

  it("won't remove a folder whose proposals are undecided", async () => {
    const { app, run, workspaceId } = await morning();
    await waitForTaskState(app, await run(), "done");
    const remove = () => fetch(`${app.url}/api/workspaces/${workspaceId}`, { method: "DELETE", headers: JSON_HEADERS });
    expect((await remove()).status).toBe(409);
    for (const c of (await review(app))[0]!.items) await decide(app, c.id, { decision: "deny" });
    expect((await remove()).status).toBe(204);
  });

  it("a hand-started task that waits at its gate when the app closes keeps the draft for the review", async () => {
    const g = await fakeGoogle();
    const dataDir = tempDir("co-restart-");
    const ollama = await startFakeServer(triageModel([{ name: "gmail_draft", arguments: REPLY }]));
    onCleanup(ollama.close);
    const dead = "http://127.0.0.1:1";
    const env = { CO_PORT: "0", CO_DATA_DIR: dataDir, OLLAMA_MODELS: dataDir, CO_OLLAMA_URL: ollama.url, CO_LLAMACPP_URL: dead, CO_LMSTUDIO_URL: dead, CO_OPENAI_COMPAT_URL: dead };
    const host = { gpu: async () => null, listenProbe: async () => [], launchers: {}, spawner: () => undefined, secretStore: testSecretStore, gmailEndpoints: endpointsFor(g) };
    const start = () => startApp(loadConfig(env, process.cwd()), createLogger({ level: "error", domain: "test", write: () => undefined }), env, host);
    const one = await start();
    await finishSignIn(g, ((await (await postJson(one, "/api/gmail/connect", CLIENT)).json()) as { authUrl: string }).authUrl);
    const ws = await createWorkspace(one, tempDir("co-ws-"));
    const id = ((await (await postJson(one, "/api/tasks", { goal: "Answer Alice", workspaceId: ws, provider: "ollama", model: "m" })).json()) as { task: { id: string } }).task.id;
    await waitForTaskState(one, id, "awaiting_plan_approval");
    await postJson(one, `/api/tasks/${id}/approve`);
    await waitForTaskState(one, id, "awaiting_tool_approval");
    await one.close();

    const two = await start();
    onCleanup(() => two.close());
    const [r] = await review(two);
    expect(r!.items.map((c) => c.status)).toEqual(["set_aside"]);
    expect((await decide(two, r!.items[0]!.id, { decision: "approve" })).status).toBe(204);
    expect(mailbox(g, "drafts")).toHaveLength(1);
  });
});

describe("whether the results are looked at", () => {
  it("counts results in a row that were never opened, and starts over when one is", async () => {
    const { app, run, schedule } = await morning({ calls: [] });
    const unopened = async () => (await getJson<{ schedules: Schedule[] }>(app, "/api/schedules")).schedules.find((s) => s.id === schedule.id)!.unopened;
    await waitForTaskState(app, await run(), "done");
    const second = await run();
    await waitForTaskState(app, second, "done");
    expect(await unopened()).toBe(2);
    expect((await postJson(app, `/api/tasks/${second}/opened`)).status).toBe(204);
    expect(await unopened()).toBe(0);
  });

  it("reports the background state the desktop shell asks for before it closes", async () => {
    const { app, run } = await morning();
    await waitForTaskState(app, await run(), "done");
    expect(await getJson(app, "/api/background")).toMatchObject({ schedulesOn: 1, activeGoals: [], toReview: 2, nextRunAt: expect.any(String), lastSkip: null });
  });
});

describe("outcomes", () => {
  it("counts drafts by what the user did with them, misses included, in the week it happened", async () => {
    const { app, dataDir, run } = await morning();
    const id = await run();
    await waitForTaskState(app, id, "done");
    const [r] = await review(app);
    await decide(app, item(r!, "gmail_label").id, { decision: "deny" });
    await decide(app, item(r!, "gmail_draft").id, { decision: "edit", args: { ...REPLY, body: "Hi" } });
    const now = await getJson<OutcomesReply>(app, "/api/outcomes");
    expect(now.weeks).toHaveLength(4);
    expect(now.weeks[0]).toMatchObject({ tasksFinished: 1, startedOnTime: 0, draftsEdited: 1, draftsKept: 0, labelsRefused: 1 });
    expect(now.reviewMinutes).toBeNull(); // never opened from the result, so there is nothing to measure

    // The same work ten days ago belongs to the week before.
    const db = new DatabaseSync(path.join(dataDir, "clockwork.db"));
    db.prepare("UPDATE tool_calls SET decided_at = ? WHERE decided_at IS NOT NULL").run(new Date(Date.now() - 10 * 86_400_000).toISOString());
    db.close();
    const later = await getJson<OutcomesReply>(app, "/api/outcomes");
    expect([later.weeks[0]!.draftsEdited, later.weeks[1]!.draftsEdited]).toEqual([0, 1]);
  });
});

describe("scheduled starts", () => {
  it("counts starts by the clock as on time, late or missed, and leaves out Run now", async () => {
    const { app, dataDir, run, schedule } = await morning({ calls: [] });
    const id = (await run()) as TaskId;
    await waitForTaskState(app, id, "done");
    const db = new DatabaseSync(path.join(dataDir, "clockwork.db"));
    const store = openScheduleStore(db);
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    store.markRun(schedule.id, ago(0), { taskId: id });
    store.markRun(schedule.id, ago(90), { taskId: id });
    store.markRun(schedule.id, ago(0), { skip: "The previous run hadn't finished." });
    db.close();
    const week = (await getJson<OutcomesReply>(app, "/api/outcomes")).weeks[0]!;
    expect([week.startedOnTime, week.startedLate, week.skipped]).toEqual([1, 1, 1]);
  });
});

describe("a long hand-started run", () => {
  it("says when it needs the user, but not when it ends within a minute", async () => {
    const notices: Notice[] = [];
    const { app } = await bootApp({ host: { onNotice: (n) => notices.push(n) }, ollama: triageModel([]) });
    const ws = await createWorkspace(app, tempDir("co-ws-"));
    const id = ((await (await postJson(app, "/api/tasks", { goal: "Quick one", workspaceId: ws, provider: "ollama", model: "m" })).json()) as { task: TaskView["task"] }).task.id;
    await waitForTaskState(app, id, "awaiting_plan_approval");
    await expect.poll(() => notices.map((n) => n.title)).toEqual(["A task needs your OK"]);
    await postJson(app, `/api/tasks/${id}/approve`);
    await waitForTaskState(app, id, "done");
    await expect.poll(async () => (await getJson<{ activeGoals: string[] }>(app, "/api/background")).activeGoals).toEqual([]);
    expect(notices).toHaveLength(1);
  });
});
