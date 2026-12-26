import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@co/core";
import { fitStepMessages } from "../src/delegation.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, postJson, startTask, tempDir, waitForTaskState } from "./harness.ts";

/**
 * When a prompt is too long, Ollama drops the oldest message that isn't a system message and says nothing. In a step
 * that message holds the task and the goal (docs/research/local-model-use-research.md, R2).
 */
type Body = { truncate?: boolean; format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[] };
const has = (b: Body, key: string) => b.format?.properties !== undefined && key in b.format.properties;

const GOAL = "Find the invoice total in the reports";
const tool = (name: string, body: string): ChatMessage => ({ role: "tool", toolName: name, toolCallId: name, content: `<tool_output name="${name}">\n${body}\n</tool_output>` });
const call = (name: string): ChatMessage => ({ role: "assistant", content: "", toolCalls: [{ id: name, name, arguments: {} }] });
const chars = (m: readonly { content: string }[]) => m.reduce((n, x) => n + x.content.length, 0);

describe("fitStepMessages", () => {
  const start: ChatMessage[] = [{ role: "system", content: "Rules." }, { role: "user", content: GOAL }];

  it("leaves a conversation that fits exactly as it is, so the engine can reuse it", () => {
    const messages = [...start, call("a"), tool("a", "x".repeat(3_000))];
    expect(fitStepMessages(messages, 4_000)).toEqual({ messages, fits: true });
  });

  it("shortens the oldest results first and never the goal, the calls or the newest result", () => {
    const messages = [...start, call("a"), tool("a", `A-start ${"a".repeat(8_000)}`), call("b"), tool("b", `B-start ${"b".repeat(8_000)}`), call("c"), tool("c", `C-start ${"c".repeat(8_000)}`)];
    const fitted = fitStepMessages(messages, 6_000);
    expect(fitted.fits).toBe(true);
    expect(chars(fitted.messages) / 3.5).toBeLessThanOrEqual(6_000);
    expect(fitted.messages.slice(0, 2)).toEqual(start);
    expect(fitted.messages.map((m) => m.role)).toEqual(messages.map((m) => m.role));
    expect(fitted.messages.at(-1)).toEqual(messages.at(-1));
    const first = fitted.messages[3]!;
    expect(first.content).toContain("A-start");
    expect(first.content).toMatch(/characters removed to make room/);
    expect(first.content).toMatch(/^<tool_output name="a">\n[\s\S]+\n<\/tool_output>$/);
    expect(first.toolCallId).toBe("a");
  });

  it("makes room for several more rounds at once, because every change costs the cached prompt", () => {
    const messages = [...start, ...["a", "b", "c", "d", "e"].flatMap((n) => [call(n), tool(n, n.repeat(4_000))])];
    const fitted = fitStepMessages(messages, 5_500);
    expect(chars(fitted.messages) / 3.5).toBeLessThanOrEqual(5_500 * 0.6);
  });

  it("keeps results the model hasn't seen yet as long as they fit", () => {
    const messages = [...start, call("old"), tool("old", "o".repeat(9_000)), call("new"), tool("n1", "1".repeat(8_000)), tool("n2", "2".repeat(8_000))];
    const fitted = fitStepMessages(messages, 5_500);
    expect(fitted.messages.slice(-2)).toEqual(messages.slice(-2));
    expect(fitted.fits).toBe(true);
  });

  it("says when even that isn't enough", () => {
    expect(fitStepMessages([...start, call("a"), tool("a", "x".repeat(8_000))], 1_000).fits).toBe(false);
  });
});

describe("a step that reads a lot", () => {
  async function run(worker: (b: Body, n: number) => { status?: number; body: unknown[] }) {
    const seen: Body[] = [];
    let n = 0;
    const ws = tempDir("co-ws-");
    for (let i = 0; i < 7; i++) writeFileSync(path.join(ws, `r${i}.txt`), `report ${i}\n${`line of report ${i} `.repeat(600)}`);
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          const body = JSON.parse(raw) as Body;
          if (has(body, "subtasks")) return void res.end(ndjson([{ message: { content: JSON.stringify({ reasoning: "r", subtasks: [{ goal: GOAL, tools: ["fs_read"], check: { kind: "none" } }] }) } }, { done: true, eval_count: 5 }]));
          if (has(body, "outcome")) return void res.end(ndjson([{ message: { content: JSON.stringify({ reasoning: "r", outcome: "completed", summary: "Found it." }) } }, { done: true, eval_count: 5 }]));
          seen.push(body);
          const reply = worker(body, n++);
          res.writeHead(reply.status ?? 200);
          res.end(ndjson(reply.body));
        },
      }),
    });
    const id = await startTask(app, await createWorkspace(app, ws, true));
    await waitForTaskState(app, id, "awaiting_plan_approval");
    await postJson(app, `/api/tasks/${id}/approve`);
    return { app, id, seen };
  }

  it("still has its goal and its newest result in every request", async () => {
    const { app, id, seen } = await run((_b, n) => ({
      body: n < 7 ? [{ message: { tool_calls: [{ function: { name: "fs_read", arguments: { path: `r${n}.txt` } } }] } }, { done: true, eval_count: 20 }] : [{ message: { content: "The total is 12." } }, { done: true, eval_count: 5 }],
    }));
    await waitForTaskState(app, id, "done");
    expect(seen).toHaveLength(8);
    for (const [n, b] of seen.entries()) {
      expect(b.messages[1]!.content).toContain(GOAL);
      if (n > 0) expect(b.messages.at(-1)!.content).toContain(`line of report ${n - 1} line of report ${n - 1}`);
      // 16,384 tokens of working context, less the 4,096 the reply may take.
      expect(chars(b.messages) / 3.5).toBeLessThan(12_288);
      expect(b.truncate).toBe(false); // the engine must refuse rather than cut in silence
    }
  });

  it("fails with a plain reason when the engine says the prompt is too long", async () => {
    const { app, id } = await run(() => ({ status: 400, body: [{ error: "the prompt is longer than the context length currently available to the model; shorten the prompt" }] }));
    const v = await waitForTaskState(app, id, "failed");
    expect(v.task.error).toMatch(/Step 1 read more than the model can hold/);
  });
});
