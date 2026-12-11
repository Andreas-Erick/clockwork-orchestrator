import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import type { App } from "../src/app.ts";
import { benchSlots, compactEarlier, isReadOnlyStep, resolveRoles } from "../src/delegation.ts";
import { resolveDependsOn } from "../src/task-store.ts";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, onCleanup, postJson, tempDir, waitForTaskState, type FakeRoute } from "./harness.ts";

interface ChatBody {
  model: string;
  format?: { properties?: Record<string, unknown> };
  messages: { role: string; content: string }[];
  tools?: unknown[];
}

const isPlanner = (b: ChatBody) => b.format?.properties !== undefined && "subtasks" in b.format.properties;
const isReport = (b: ChatBody) => b.format?.properties !== undefined && "outcome" in b.format.properties;
const text = (content: string) => [{ message: { content } }, { done: true, eval_count: 5 }];
const report = (outcome: "completed" | "blocked", summary: string) => text(JSON.stringify({ reasoning: "ok", outcome, summary }));
const stepGoalOf = (b: ChatBody) => /Step: (.*)/.exec(b.messages.at(-1)?.content ?? "")?.[1] ?? "";

const SMALL = "small:1b";
const BIG = "big:27b";

async function startRun(app: App, ws: string, body: Record<string, unknown>): Promise<string> {
  const wsId = await createWorkspace(app, ws);
  const res = await postJson(app, "/api/tasks", { goal: "Look around", workspaceId: wsId, provider: "ollama", model: BIG, ...body });
  expect(res.status).toBe(201);
  const id = ((await res.json()) as { task: { id: string } }).task.id;
  await waitForTaskState(app, id, "awaiting_plan_approval");
  expect((await postJson(app, `/api/tasks/${id}/approve`)).status).toBe(204);
  return id;
}

const threeSteps = {
  reasoning: "Plan.",
  subtasks: [
    { goal: "Step A", tools: [], check: { kind: "none" } },
    { goal: "Step B", tools: [], check: { kind: "none" } },
    { goal: "Step C", tools: [], check: { kind: "none" }, dependsOn: [] },
  ],
};

describe("Gear Train: worker, then one batched escalation", () => {
  it("defers a blocked step and its dependants, then runs them all on the escalation model with one swap", async () => {
    const seen: ChatBody[] = [];
    const ollama = fakeOllama({
      models: [{ name: SMALL }, { name: BIG }],
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as ChatBody;
        seen.push(body);
        res.writeHead(200);
        if (isPlanner(body)) return void res.end(ndjson(text(JSON.stringify(threeSteps))));
        if (isReport(body)) {
          const blocked = body.model === SMALL && stepGoalOf(body) === "Step A";
          return void res.end(ndjson(blocked ? report("blocked", "Too hard") : report("completed", `${stepGoalOf(body)} by ${body.model}`)));
        }
        res.end(ndjson(text("Done.")));
      },
    });
    const { app } = await bootApp({ ollama });
    const id = await startRun(app, tempDir("co-ws-"), { roles: { worker: { provider: "ollama", model: SMALL }, escalation: { provider: "ollama", model: BIG } } });
    const done = await waitForTaskState(app, id, "done");

    const [a, b, c] = done.subtasks;
    expect(a).toMatchObject({ state: "succeeded", escalated: true, model: BIG, summary: `Step A by ${BIG}` });
    expect(a?.escalationReason).toMatch(/Step 1 is blocked: Too hard/);
    expect(b).toMatchObject({ escalated: true, model: BIG });
    expect(b?.escalationReason).toMatch(/Waits for step 1/);
    // Step C declared no dependencies, so the worker finished it without help.
    expect(c).toMatchObject({ escalated: false, model: SMALL, summary: `Step C by ${SMALL}` });
    expect(done.task.summary).toContain(`[${BIG}] Step A by ${BIG}`);

    // One swap: every worker-model call comes before the first escalation-model call.
    const executionModels = seen.filter((x) => !isPlanner(x)).map((x) => x.model);
    expect(executionModels.lastIndexOf(SMALL)).toBeLessThan(executionModels.indexOf(BIG));
  });

  it("fails the run instead of deferring when no escalation model is set", async () => {
    const ollama = fakeOllama({
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as ChatBody;
        res.writeHead(200);
        if (isPlanner(body)) return void res.end(ndjson(text(JSON.stringify(threeSteps))));
        if (isReport(body)) return void res.end(ndjson(report("blocked", "Too hard")));
        res.end(ndjson(text("Done.")));
      },
    });
    const { app } = await bootApp({ ollama });
    const id = await startRun(app, tempDir("co-ws-"), {});
    const failed = await waitForTaskState(app, id, "failed");
    expect(failed.task.error).toMatch(/is blocked: Too hard/);
    expect(failed.subtasks.some((s) => s.state === "deferred")).toBe(false);
  });
});

describe("worker prompts", () => {
  it("send a byte-identical system prompt and tool list for every step of a task", async () => {
    const seen: ChatBody[] = [];
    const twoReads = {
      reasoning: "Plan.",
      subtasks: [
        { goal: "List the folder", tools: ["fs_list"], check: { kind: "none" } },
        { goal: "Search it", tools: ["fs_search"], check: { kind: "none" } },
      ],
    };
    const ollama = fakeOllama({
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as ChatBody;
        seen.push(body);
        res.writeHead(200);
        if (isPlanner(body)) return void res.end(ndjson(text(JSON.stringify(twoReads))));
        if (isReport(body)) return void res.end(ndjson(report("completed", "ok")));
        res.end(ndjson(text("Done.")));
      },
    });
    const { app } = await bootApp({ ollama });
    const id = await startRun(app, tempDir("co-ws-"), {});
    await waitForTaskState(app, id, "done");
    const workers = seen.filter((x) => !isPlanner(x) && !isReport(x));
    expect(workers).toHaveLength(2);
    expect(workers[0]?.messages[0]).toEqual(workers[1]?.messages[0]);
    expect(JSON.stringify(workers[0]?.tools)).toBe(JSON.stringify(workers[1]?.tools));
    expect(workers[1]?.messages[1]?.content).toContain("Tools allowed for this step: fs_search.");
  });
});

describe("malformed tool calls from an OpenAI-compatible engine", () => {
  it("go back to the model as a tool error and the step carries on", async () => {
    const requests: { messages: { role: string; content: string }[] }[] = [];
    const sse = (res: ServerResponse, chunks: unknown[]) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n");
    };
    const content = (t: string) => ({ choices: [{ delta: { content: t }, finish_reason: "stop" }] });
    const llama: FakeRoute = (req, raw, res) => {
      if (req.url === "/v1/models") return void res.end(JSON.stringify({ data: [{ id: "m" }] }));
      const body = JSON.parse(raw) as { messages: { role: string; content: string }[]; response_format?: { json_schema: { schema: { properties: Record<string, unknown> } } } };
      requests.push(body);
      const props = body.response_format?.json_schema.schema.properties;
      if (props && "subtasks" in props) {
        return sse(res, [content(JSON.stringify({ reasoning: "r", subtasks: [{ goal: "List the folder", tools: ["fs_list"], check: { kind: "none" } }] }))]);
      }
      if (props && "outcome" in props) return sse(res, [content(JSON.stringify({ reasoning: "r", outcome: "completed", summary: "Listed" }))]);
      const toolTurns = body.messages.filter((m) => m.role === "tool").length;
      if (toolTurns === 0) {
        return sse(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "bad", function: { name: "fs_list", arguments: '{"path": .}' } }] }, finish_reason: "tool_calls" }] }]);
      }
      if (toolTurns === 1) {
        return sse(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "good", function: { name: "fs_list", arguments: '{"path": ".",}' } }] }, finish_reason: "tool_calls" }] }]);
      }
      return sse(res, [content("Listed the folder.")]);
    };
    const fake = await startFakeServer(llama);
    onCleanup(fake.close);
    const { app } = await bootApp({ env: { CO_LLAMACPP_URL: fake.url } });
    const wsId = await createWorkspace(app, tempDir("co-ws-"));
    const res = await postJson(app, "/api/tasks", { goal: "List", workspaceId: wsId, provider: "llamacpp", model: "m" });
    const id = ((await res.json()) as { task: { id: string } }).task.id;
    await waitForTaskState(app, id, "awaiting_plan_approval");
    await postJson(app, `/api/tasks/${id}/approve`);
    const done = await waitForTaskState(app, id, "done");

    const errorTurn = requests.flatMap((r) => r.messages).find((m) => m.role === "tool" && m.content.includes("was not run"));
    expect(errorTurn?.content).toMatch(/arguments were not valid JSON/);
    // The second call had a trailing comma: repaired and actually run.
    expect(done.toolCalls.map((c) => [c.name, c.status])).toEqual([["fs_list", "done"]]);
  });
});

describe("pure helpers", () => {
  it("resolveRoles drops an escalation model equal to the worker", () => {
    const base = { provider: "ollama" as const, model: BIG };
    expect(resolveRoles({ ...base, roles: null })).toEqual({ planner: { provider: "ollama", model: BIG }, worker: { provider: "ollama", model: BIG }, escalation: null });
    expect(resolveRoles({ ...base, roles: { escalation: { provider: "ollama", model: BIG } } }).escalation).toBeNull();
    expect(resolveRoles({ ...base, roles: { worker: { provider: "ollama", model: SMALL }, escalation: { provider: "ollama", model: BIG } } }).escalation).toEqual({
      provider: "ollama",
      model: BIG,
    });
  });

  it("benchSlots caps configured slots by the KV caches that fit, and is 1 when anything is unknown", () => {
    expect(benchSlots({ configuredSlots: 4, freeVramMb: 3000, kvPerSlotMb: 1000 })).toBe(4);
    expect(benchSlots({ configuredSlots: 4, freeVramMb: 1500, kvPerSlotMb: 1000 })).toBe(2);
    expect(benchSlots({ configuredSlots: 4, freeVramMb: 900, kvPerSlotMb: 1000 })).toBe(1);
    expect(benchSlots({ configuredSlots: 4, freeVramMb: null, kvPerSlotMb: 1000 })).toBe(1);
    expect(benchSlots({ configuredSlots: 1, freeVramMb: 99_999, kvPerSlotMb: 1 })).toBe(1);
  });

  it("isReadOnlyStep accepts only non-mutating built-ins without a command check", () => {
    expect(isReadOnlyStep({ tools: ["fs_read", "fs_search"], check: { kind: "none" } })).toBe(true);
    expect(isReadOnlyStep({ tools: ["fs_write"], check: { kind: "none" } })).toBe(false);
    expect(isReadOnlyStep({ tools: ["mcp__x__y"], check: { kind: "none" } })).toBe(false);
    expect(isReadOnlyStep({ tools: ["fs_read"], check: { kind: "command", argv: ["node"] } })).toBe(false);
  });

  it("resolveDependsOn defaults to every earlier step and drops self or forward references", () => {
    expect(resolveDependsOn(undefined, 3)).toEqual([0, 1, 2]);
    expect(resolveDependsOn([], 3)).toEqual([]);
    expect(resolveDependsOn([2, 2, 4, 5], 3)).toEqual([1]);
  });

  it("compactEarlier keeps the newest three summaries in full", () => {
    const long = "x".repeat(300);
    const out = compactEarlier([1, 2, 3, 4].map((n) => ({ stepNumber: n, text: long })));
    expect(out[0]!.length).toBeLessThan(long.length);
    expect(out[3]).toBe(`4. ${long}`);
  });
});
