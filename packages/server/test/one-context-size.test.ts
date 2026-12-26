import { describe, expect, it } from "vitest";
import { OS_HEADROOM_MB, computeKvCacheMb, type Capabilities, type GoldenCase, type GoldenStreamEvent, type GpuStatus, type HorologistStreamEvent, type ModelArchitecture, type ModelProvider, type ResidentModel } from "@co/core";
import type { App } from "../src/app.ts";
import { createEnginesService } from "../src/engines.ts";
import { createLogger } from "../src/log.ts";
import { parallelSlotsFor } from "../src/parallel-benches.ts";
import { EngineScheduler } from "../src/scheduler.ts";
import { bootApp, createWorkspace, fakeOllama, getJson, ndjson, postJson, readSse, startTask, tempDir, waitForTaskState } from "./harness.ts";

/**
 * Ollama restarts a model whenever a request asks for another `num_ctx`, and the prompt cache goes with it. So every
 * call the app makes to one chat model must ask for the same size (docs/research/local-model-use-research.md, R1).
 */
type Body = { model: string; format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[]; options?: { num_ctx?: number } };

/** Big enough to get the 32K default, where the old per-feature sizes (16K, 8K) differ from it. */
const BIG = 17e9;
const has = (b: Body, key: string) => b.format?.properties !== undefined && key in b.format.properties;

async function boot(): Promise<{ app: App; seen: Body[] }> {
  const seen: Body[] = [];
  const { app } = await bootApp({
    ollama: fakeOllama({
      models: [{ name: "m", size: BIG }],
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as Body;
        seen.push(body);
        const reply = has(body, "subtasks")
          ? { reasoning: "r", subtasks: [{ goal: "Look around", tools: [], check: { kind: "none" } }, { goal: "Look again", tools: [], check: { kind: "none" } }] }
          : has(body, "outcome")
            ? { reasoning: "r", outcome: "completed", summary: "Looked." }
            : has(body, "edits")
              ? { edits: [] }
              : has(body, "instructions")
                ? { rationale: "r", instructions: "Be exact." }
                : "Done.";
        res.end(ndjson([{ message: { content: typeof reply === "string" ? reply : JSON.stringify(reply) } }, { done: true, eval_count: 5 }]));
      },
    }),
  });
  await app.engines.rescan(new AbortController().signal); // as at startup, before a model can be picked
  return { app, seen };
}

const sizes = (seen: readonly Body[]) => [...new Set(seen.map((b) => b.options?.num_ctx))];

describe("one context size per model", () => {
  it("plans, works and reports on a task with the size chat uses", async () => {
    const { app, seen } = await boot();
    const id = await startTask(app, await createWorkspace(app, tempDir("co-ws-")));
    await waitForTaskState(app, id, "awaiting_plan_approval");
    await postJson(app, `/api/tasks/${id}/approve`);
    await waitForTaskState(app, id, "done");
    expect(seen).toHaveLength(5); // plan, then work and report for each of two steps
    expect(sizes(seen)).toEqual([app.engines.defaultNumCtx("ollama", "m")]);
    expect(sizes(seen)).toEqual([32_768]);
  });

  it("suggests edits with it", async () => {
    const { app, seen } = await boot();
    await readSse(await postJson(app, "/api/edits/suggest", { text: "Some text.", instruction: "Fix grammar", provider: "ollama", model: "m" }));
    expect(sizes(seen)).toEqual([32_768]);
  });

  it("runs the test questions and tunes the instructions with it", async () => {
    const { app, seen } = await boot();
    await readSse<GoldenStreamEvent>(await postJson(app, "/api/golden/run", { provider: "ollama", model: "m" }));
    const { cases } = await getJson<{ cases: GoldenCase[] }>(app, "/api/golden/cases");
    const { id: _id, source: _source, createdAt: _createdAt, ...report } = cases.find((c) => c.role === "report")!;
    for (let i = 0; i < 7; i++) await postJson(app, "/api/golden/cases", { ...report, title: `Report ${i}` });
    await readSse<HorologistStreamEvent>(await postJson(app, "/api/horologist/run", { provider: "ollama", model: "m", role: "report", budget: 1, repeats: 1 }));
    expect(seen.some((b) => has(b, "instructions"))).toBe(true);
    expect(sizes(seen)).toEqual([32_768]);
  });

  it("writes and judges the writing comparison with it", async () => {
    const { app, seen } = await boot();
    const { cases } = await getJson<{ cases: { id: string }[] }>(app, "/api/writing/cases");
    await readSse(await postJson(app, "/api/writing/runs", { candidate: { provider: "ollama", model: "m" }, caseIds: [cases[0]!.id] }));
    expect(seen.length).toBeGreaterThan(0);
    expect(sizes(seen)).toEqual([32_768]);
  });
});

const CAPS: Capabilities = { tools: true, thinking: true, structuredOutput: "json_schema", ctxControl: true, loadUnload: true, vramIntrospection: true, streamingToolDeltas: "whole", minP: true, pull: true };
const ARCH: ModelArchitecture = { layers: 40, kvHeads: 8, headDim: 128 };

async function enginesWith(gpu: () => GpuStatus, resident: () => ResidentModel[]) {
  const provider: ModelProvider = {
    id: "ollama",
    label: "Ollama",
    baseUrl: "http://127.0.0.1:1",
    detect: async () => ({ reachable: true, warnings: [] }),
    listModels: async () => [{ id: "m", sizeBytes: BIG }],
    capabilities: () => CAPS,
    chat: async function* () {},
    loaded: async () => resident(),
    showModel: async () => ARCH,
  };
  const engines = createEnginesService({
    providers: new Map([["ollama", provider]]),
    scheduler: new EngineScheduler(1),
    gpu: async () => gpu(),
    pendingGates: () => 0,
    log: createLogger({ level: "error", domain: "t", write: () => undefined }),
    env: { OLLAMA_KV_CACHE_TYPE: "q8_0" },
  });
  await engines.rescan(new AbortController().signal);
  return engines;
}

describe("the size stays put while the model is loaded", () => {
  const signal = new AbortController().signal;
  /** The largest card on which 32K still counts as too tight once the desktop uses its usual share. */
  const tightCard = async () => {
    for (let totalMb = 40_000; totalMb > 17_000; totalMb -= 50) {
      const busy = await enginesWith(() => ({ name: "g", usedMb: OS_HEADROOM_MB, totalMb }), () => []);
      await busy.status(signal);
      if (busy.defaultNumCtx("ollama", "m") < 32_768) return totalMb;
    }
    throw new Error("no card size steps the context down");
  };

  it("keeps a larger loaded size instead of reloading for a smaller one", async () => {
    const totalMb = await tightCard();
    const loaded: ResidentModel[] = [{ provider: "ollama", model: "m", numCtx: 32_768 }];
    const engines = await enginesWith(() => ({ name: "g", usedMb: OS_HEADROOM_MB, totalMb }), () => loaded);
    await engines.status(signal);
    expect(engines.defaultNumCtx("ollama", "m")).toBe(32_768);
  });

  it("doesn't settle for a smaller size another program loaded, or one larger than the model reads reliably", async () => {
    const totalMb = 48_000;
    for (const numCtx of [4_096, 131_072]) {
      const engines = await enginesWith(() => ({ name: "g", usedMb: 500, totalMb }), () => [{ provider: "ollama", model: "m", numCtx }]);
      await engines.status(signal);
      expect(engines.defaultNumCtx("ollama", "m")).toBe(32_768);
    }
  });
});

describe("parallel steps", () => {
  it("count the memory of a slot at the size the steps really use", async () => {
    const perSlot = computeKvCacheMb(ARCH, 32_768, 1, "q8_0", BIG);
    const totalMb = 48_000;
    const env = { OLLAMA_NUM_PARALLEL: "2", OLLAMA_KV_CACHE_TYPE: "q8_0" };
    const slotsWithFree = async (freeMb: number) => {
      const engines = await enginesWith(() => ({ name: "g", usedMb: totalMb - freeMb, totalMb }), () => []);
      await engines.status(new AbortController().signal);
      return parallelSlotsFor({ provider: "ollama", model: "m" }, env, engines);
    };
    // Room for a second 16K slot is not room for a second 32K one.
    expect(await slotsWithFree(Math.ceil(perSlot * 0.75))).toBe(1);
    expect(await slotsWithFree(Math.ceil(perSlot * 4) + 4_096)).toBe(2);
  });
});
