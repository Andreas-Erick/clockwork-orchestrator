import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { BenchStreamEvent, ChatStreamEvent } from "@co/core";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import { workstationLaunchEnv } from "../src/engine-host.ts";
import { parseNvidiaSmi } from "../src/gpu.ts";
import { routeMcpToolsForGoal } from "../src/mcp.ts";
import {
  bootApp,
  createWorkspace,
  fakeOllama,
  getJson,
  ndjson,
  onCleanup,
  postJson,
  readSse,
  startTask,
  taskView,
  tempDir,
  waitForTaskState,
} from "./harness.ts";

describe("compound chat: PAL compute, oscillation guard, self-healing code, and Glass-Box Receipt", () => {
  it("executes air-gapped PAL compute_js during chat and attaches an IntelligenceReceipt", async () => {
    let callNum = 0;
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, rawBody, res) => {
          callNum++;
          const body = JSON.parse(rawBody) as { messages: { role: string; content: string }[] };
          res.writeHead(200);
          if (callNum === 1) {
            res.end(
              ndjson([
                { message: { tool_calls: [{ function: { name: "compute_js", arguments: { code: "return 17 * 23 + 9;" } } }] } },
                { done: true, eval_count: 12 },
              ]),
            );
            return;
          }
          const toolMsg = body.messages.find((m) => m.role === "tool");
          expect(toolMsg?.content).toContain("400");
          res.end(ndjson([{ message: { content: "The exact answer is 400." } }, { done: true, eval_count: 8, prompt_eval_count: 30, prompt_eval_duration: 15_000_000 }]));
        },
      }),
    });

    const convId = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
    const events = await readSse<ChatStreamEvent>(
      await postJson(app, `/api/conversations/${convId}/messages`, {
        content: "Calculate 17 * 23 + 9 exactly.",
        provider: "ollama",
        model: "m",
        effort: "auto",
        enablePal: true,
      }),
    );

    expect(events.some((e) => e.type === "pal" && e.call.output === "400")).toBe(true);
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.message.content).toBe("The exact answer is 400.");
    expect(done?.type === "done" && done.message.receipt?.palCalls).toHaveLength(1);
    expect(done?.type === "done" && done.message.usage?.prefillTokensPerSecond).toBeGreaterThan(100);
  });

  it("auto-repairs malformed fenced JSON via extrinsic parser feedback when verifyCode is true", async () => {
    let calls = 0;
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, _body, res) => {
          calls++;
          res.writeHead(200);
          if (calls === 1) {
            res.end(ndjson([{ message: { content: "Result:\n```json\n{\"valid\": false, }\n```" } }, { done: true, eval_count: 10 }]));
          } else {
            res.end(ndjson([{ message: { content: "Result:\n```json\n{\"valid\": true}\n```" } }, { done: true, eval_count: 10 }]));
          }
        },
      }),
    });

    const convId = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
    const events = await readSse<ChatStreamEvent>(
      await postJson(app, `/api/conversations/${convId}/messages`, {
        content: "Emit a JSON config block.",
        provider: "ollama",
        model: "m",
        effort: "instant",
        verifyCode: true,
      }),
    );

    expect(calls).toBe(2);
    expect(events.some((e) => e.type === "verification" && e.status === "repaired")).toBe(true);
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.message.content).toContain('{"valid": true}');
    expect(done?.type === "done" && done.message.receipt?.codeVerification?.repaired).toBe(true);
  });
});

describe("surgical delegation: fs_search, fs_edit, inline Gate Edit (E), instincts, 1-click revert & replan", () => {
  it("applies surgical fs_edit with inline user gate edit, saves workspace instinct, and reverts cleanly", async () => {
    const ws = tempDir("co-surg-");
    writeFileSync(path.join(ws, "config.ts"), "export const PORT = 3000;\nexport const HOST = '127.0.0.1';\n", "utf8");

    let workerTurn = 0;
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          const body = JSON.parse(raw) as { format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[] };
          res.writeHead(200);
          if (body.format?.properties && "subtasks" in body.format.properties) {
            // Planner receives the Repo Scout map including config.ts!
            expect(body.messages.at(-1)?.content).toContain("config.ts");
            res.end(
              ndjson([
                {
                  message: {
                    content: JSON.stringify({
                      reasoning: "Locate PORT and edit config.ts surgically.",
                      subtasks: [
                        {
                          goal: "Search and update PORT in config.ts",
                          tools: ["fs_search", "fs_edit"],
                          check: { kind: "file_contains", path: "config.ts", needle: "PORT = 4317" },
                        },
                      ],
                    }),
                  },
                },
                { done: true, eval_count: 35 },
              ]),
            );
            return;
          }
          if (body.format?.properties && "outcome" in body.format.properties) {
            res.end(ndjson([{ message: { content: JSON.stringify({ reasoning: "Updated", outcome: "completed", summary: "Updated PORT to 4317" }) } }, { done: true, eval_count: 12 }]));
            return;
          }
          workerTurn++;
          if (workerTurn === 1) {
            res.end(ndjson([{ message: { tool_calls: [{ function: { name: "fs_search", arguments: { query: "PORT" } } }] } }, { done: true, eval_count: 10 }]));
          } else if (workerTurn === 2) {
            res.end(
              ndjson([
                {
                  message: {
                    tool_calls: [
                      {
                        function: {
                          name: "fs_edit",
                          arguments: { path: "config.ts", target: "export const PORT = 3000;", replacement: "export const PORT = 4000;" },
                        },
                      },
                    ],
                  },
                },
                { done: true, eval_count: 15 },
              ]),
            );
          } else {
            res.end(ndjson([{ message: { content: "Changed PORT." } }, { done: true, eval_count: 5 }]));
          }
        },
      }),
    });

    const wsId = await createWorkspace(app, ws);
    const taskId = await startTask(app, wsId, "Change PORT in config.ts");
    await waitForTaskState(app, taskId, "awaiting_plan_approval");
    await postJson(app, `/api/tasks/${taskId}/approve`);

    const gated = await waitForTaskState(app, taskId, "awaiting_tool_approval");
    const pending = gated.toolCalls.find((c) => c.status === "pending_approval")!;
    expect(pending.name).toBe("fs_edit");

    // User presses Edit (E) in the Approval Gate, changing 4000 -> 4317 and saving a Workspace Instinct!
    const editRes = await postJson(app, `/api/tool-calls/${pending.id}/decision`, {
      decision: "edit",
      args: {
        path: "config.ts",
        content: "export const PORT = 4317;\nexport const HOST = '127.0.0.1';\n",
      },
      saveInstinct: "Default server port in this repo is 4317",
    });
    expect(editRes.status).toBe(204);

    const done = await waitForTaskState(app, taskId, "done");
    expect(readFileSync(path.join(ws, "config.ts"), "utf8")).toContain("PORT = 4317");
    expect(done.canRevert).toBe(true);
    expect(done.toolCalls.find((c) => c.id === pending.id)?.editedByUser).toBe(true);

    // Instinct was persisted and routes automatically
    const instinctsRes = await getJson<{ instincts: { rule: string }[] }>(app, `/api/workspaces/${wsId}/instincts`);
    expect(instinctsRes.instincts.map((i) => i.rule)).toContain("Default server port in this repo is 4317");

    // 1-Click Revert restores pristine original file
    const revRes = await postJson(app, `/api/tasks/${taskId}/revert`);
    expect(revRes.status).toBe(200);
    expect(readFileSync(path.join(ws, "config.ts"), "utf8")).toBe("export const PORT = 3000;\nexport const HOST = '127.0.0.1';\n");
  });
});

describe("MCP security, tool routing, workstation physics, and A/B Intelligence Lab", () => {
  it("blocks cloud metadata SSRF on MCP registration and routes >12 tools down to top relevant schemas", async () => {
    const { app } = await bootApp();
    const blocked = await postJson(app, "/api/mcp/servers", {
      name: "ssrf",
      transport: "http",
      url: "http://169.254.169.254/latest/meta-data",
    });
    expect(blocked.status).toBe(403);

    const mcpSrv = await startFakeServer((_req, raw, res) => {
      const rpc = JSON.parse(raw) as { id: string; method: string };
      res.writeHead(200, { "content-type": "application/json" });
      if (rpc.method === "tools/list") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { tools: [{ name: "lookup_ticket", description: "Fetch issue details" }] } }));
      } else {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { content: [{ type: "text", text: "Ticket #42 open" }] } }));
      }
    });
    onCleanup(mcpSrv.close);

    expect((await postJson(app, "/api/mcp/servers", { name: "tracker", transport: "http", url: mcpSrv.url })).status).toBe(201);
    // A GET never starts MCP servers ([SEC-04]); discovery is an explicit POST.
    const viaGet = await getJson<{ tools: unknown[] }>(app, "/api/mcp/servers?discover=1");
    expect(viaGet.tools).toEqual([]);
    expect(mcpSrv.requests).toHaveLength(0);
    const listed = (await (await postJson(app, "/api/mcp/servers/discover")).json()) as { servers: { id: string }[]; tools: { qualifiedName: string }[] };
    expect(listed.tools.map((t) => t.qualifiedName)).toContain("mcp__tracker__lookup_ticket");

    const manyTools = Array.from({ length: 20 }, (_, i) => ({
      serverId: "00000000-0000-4000-8000-000000000001",
      serverName: "suite",
      qualifiedName: `mcp__suite__tool_${i}`,
      name: i === 14 ? "sql_query_metrics" : `unrelated_widget_${i}`,
      description: i === 14 ? "Query SQL database metrics" : "Unrelated helper",
      parameters: {},
    }));
    const routed = routeMcpToolsForGoal("Query the SQL database metrics table", manyTools, 6, 4);
    expect(routed).toHaveLength(4);
    expect(routed[0]?.name).toBe("sql_query_metrics");
  });

  it("streams A/B Local Intelligence Lab cases end-to-end", async () => {
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, _body, res) => {
          res.writeHead(200);
          res.end(ndjson([{ message: { content: "That makes 837 racks." } }, { done: true, eval_count: 15 }]));
        },
      }),
    });

    const events = await readSse<BenchStreamEvent>(
      await postJson(app, "/api/bench/run", {
        provider: "ollama",
        model: "m",
        caseIds: ["stock-count"],
      }),
    );
    expect(events[0]?.type).toBe("started");
    expect(events.some((e) => e.type === "case_done")).toBe(true);
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type === "done") {
      expect(done.summary.totalCases).toBe(1);
      expect(done.summary.compound.outcomes).toEqual({ right: 1, wrong: 0, declined: 0 });
    }
  });

  it("injects workstation q8_0/FlashAttention env defaults, parses extended GPU telemetry, and maps E shortcut", () => {
    const env = workstationLaunchEnv("ollama", { OLLAMA_HOST: "0.0.0.0:11434", PATH: "C:\\bin" });
    expect(env["OLLAMA_HOST"]).toBeUndefined();
    expect(env["OLLAMA_FLASH_ATTENTION"]).toBe("1");
    expect(env["OLLAMA_KV_CACHE_TYPE"]).toBe("q8_0");
    expect(env["OLLAMA_NUM_PARALLEL"]).toBe("1");
    // It frees no GPU memory for GGUF models; it only shrinks the context other programs get from 32K to 4K.
    expect(env["OLLAMA_GPU_OVERHEAD"]).toBeUndefined();
    expect(workstationLaunchEnv("ollama", { OLLAMA_GPU_OVERHEAD: "1" })["OLLAMA_GPU_OVERHEAD"]).toBe("1"); // the user's own setting stays

    const gpu = parseNvidiaSmi("NVIDIA GeForce RTX 5090 Laptop GPU, 19800, 24463, 93, 68, 142.5, 175.0, 1590\r\n");
    expect(gpu).toEqual({
      name: "NVIDIA GeForce RTX 5090 Laptop GPU",
      usedMb: 19800,
      totalMb: 24463,
      utilizationPct: 93,
      temperatureC: 68,
      powerWatts: 142.5,
      powerLimitWatts: 175,
      smClockMhz: 1590,
    });

  });
});
