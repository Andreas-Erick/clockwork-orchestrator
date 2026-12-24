import { describe, expect, it } from "vitest";
import type { Schedule, TaskView } from "@co/core";
import { JSON_HEADERS, bootApp, createWorkspace, fakeOllama, getJson, ndjson, postJson, taskView, tempDir, waitForTaskState } from "./harness.ts";

type Body = { format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[] };

/** A model that plans one step writing notes.txt (optionally checked by a command), then calls fs_write. */
function plannerModel(check: unknown = { kind: "none" }) {
  return fakeOllama({
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as Body;
      const props = body.format?.properties ?? {};
      const reply = (msg: unknown) => res.end(ndjson([{ message: msg }, { done: true, eval_count: 5 }]));
      res.writeHead(200);
      if ("subtasks" in props) return reply({ content: JSON.stringify({ reasoning: "r", subtasks: [{ goal: "Write notes.txt", tools: ["fs_write"], check }] }) });
      if ("outcome" in props) return reply({ content: JSON.stringify({ reasoning: "ok", outcome: "completed", summary: "Wrote it." }) });
      if (body.messages.some((m) => m.role === "tool")) return reply({ content: "Done." });
      reply({ tool_calls: [{ function: { name: "fs_write", arguments: { path: "notes.txt", content: "hi" } } }] });
    },
  });
}

// 2026-12-14 is a Monday; local time so the test holds in any zone.
let clock = new Date(2026, 11, 14, 7, 0);
const at = (h: number, m = 0) => (clock = new Date(2026, 11, 14, h, m));

async function setup(check?: unknown) {
  at(7, 0);
  const { app } = await bootApp({ ollama: plannerModel(check), host: { scheduleClock: () => clock } });
  const workspaceId = await createWorkspace(app, tempDir("co-sched-ws-"));
  const create = (extra: Record<string, unknown> = {}) =>
    postJson(app, "/api/schedules", { goal: "Write my morning notes", workspaceId, provider: "ollama", model: "m", time: "08:00", days: [1, 2, 3, 4, 5], ...extra });
  const list = async () => (await getJson<{ schedules: Schedule[] }>(app, "/api/schedules")).schedules;
  const tasks = async () => (await getJson<{ tasks: { id: string }[] }>(app, "/api/tasks")).tasks;
  return { app, workspaceId, create, list, tasks };
}

describe("scheduled tasks", () => {
  it("starts the task once at its time and, with start-without-asking, runs the plan up to the Approval Gate", async () => {
    const { app, create, list, tasks } = await setup();
    expect((await create({ startWithoutAsking: true })).status).toBe(201);

    app.schedules.tick();
    expect(await tasks()).toHaveLength(0); // 07:00: not yet

    at(8, 0);
    app.schedules.tick();
    app.schedules.tick(); // a second tick in the same minute doesn't start it again
    const [s] = await list();
    expect(s!.lastTaskId).not.toBeNull();
    expect(await tasks()).toHaveLength(1);
    // No plan approval needed, but the file write still waits for the user.
    const gated: TaskView = await waitForTaskState(app, s!.lastTaskId!, "awaiting_tool_approval");
    expect(gated.toolCalls.find((c) => c.status === "pending_approval")?.name).toBe("fs_write");

    // Tuesday 08:00: the previous run is still waiting, so this one is skipped and says why.
    clock = new Date(2026, 11, 15, 8, 0);
    app.schedules.tick();
    expect(await tasks()).toHaveLength(1);
    expect((await list())[0]!.lastSkip).toBe("The previous run hadn't finished.");
  });

  it("waits for plan approval by default, and always for a plan with a check command", async () => {
    const plain = await setup();
    await plain.create();
    at(8, 0);
    plain.app.schedules.tick();
    const id = (await plain.list())[0]!.lastTaskId!;
    expect((await waitForTaskState(plain.app, id, "awaiting_plan_approval")).task.stage).toBeNull();

    const withCommand = await setup({ kind: "command", argv: ["node", "-e", "0"] });
    await withCommand.create({ startWithoutAsking: true });
    at(8, 0);
    withCommand.app.schedules.tick();
    const cmdId = (await withCommand.list())[0]!.lastTaskId!;
    await waitForTaskState(withCommand.app, cmdId, "awaiting_plan_approval");
    await expect.poll(async () => (await taskView(withCommand.app, cmdId)).task.stage).toMatch(/check command, so it waits for you/);
  });

  it("can be run now, paused, changed and deleted", async () => {
    const { app, create, list } = await setup();
    const { schedule } = (await (await create()).json()) as { schedule: Schedule };
    const patch = (body: unknown) => fetch(`${app.url}/api/schedules/${schedule.id}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) });

    const ran = await postJson(app, `/api/schedules/${schedule.id}/run`);
    expect(ran.status).toBe(201);
    const { task } = (await ran.json()) as { task: { id: string } };
    expect((await list())[0]!.lastTaskId).toBe(task.id);
    expect((await postJson(app, `/api/schedules/${schedule.id}/run`)).status).toBe(409); // still running

    expect((await patch({ enabled: false })).status).toBe(200);
    expect((await patch({})).status).toBe(422);
    expect((await patch({ time: "25:00" })).status).toBe(422);
    const changed = (await (await patch({ time: "09:30", days: [6] })).json()) as { schedule: Schedule };
    expect([changed.schedule.time, changed.schedule.days]).toEqual(["09:30", [6]]);

    expect((await fetch(`${app.url}/api/schedules/${schedule.id}`, { method: "DELETE" })).status).toBe(204);
    expect(await list()).toEqual([]);
    expect((await postJson(app, `/api/schedules/${schedule.id}/run`)).status).toBe(404);
  });

  it("refuses a schedule for an unknown folder", async () => {
    const { create } = await setup();
    expect((await create({ workspaceId: "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });
});

it("a changed time or turning a schedule back on never runs it for a time already past", async () => {
  const { app, create, tasks } = await setup();
  const { schedule } = (await (await create()).json()) as { schedule: Schedule };
  const patch = (body: unknown) => fetch(`${app.url}/api/schedules/${schedule.id}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) });
  at(10, 0);
  await patch({ time: "09:00" });
  app.schedules.tick();
  expect(await tasks()).toHaveLength(0);
  await patch({ enabled: false });
  clock = new Date(2026, 11, 15, 9, 30);
  await patch({ enabled: true });
  app.schedules.tick();
  expect(await tasks()).toHaveLength(0);
});
