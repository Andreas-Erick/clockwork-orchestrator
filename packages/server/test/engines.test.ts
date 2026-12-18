import { describe, expect, it } from "vitest";
import { estimateFootprintMb, estimateLoadMs, OS_HEADROOM_MB, type Capabilities, type GpuStatus, type ModelProvider, type ResidentModel } from "@co/core";
import { tmpdir } from "node:os";
import path from "node:path";
import { detachedSpawner } from "../src/engine-host.ts";
import { createEnginesService } from "../src/engines.ts";
import { createLogger } from "../src/log.ts";
import { EngineScheduler } from "../src/scheduler.ts";
import { bootApp } from "./harness.ts";

const CAPS: Capabilities = { tools: true, thinking: true, structuredOutput: "json_schema", ctxControl: true, loadUnload: true, vramIntrospection: true, streamingToolDeltas: "whole", minP: true, pull: true };
const SIZE = 10e9;

function fakeProvider(resident: ResidentModel[] = []): ModelProvider {
  return {
    id: "ollama",
    label: "Ollama",
    baseUrl: "http://127.0.0.1:1",
    detect: async () => ({ reachable: true, warnings: [] }),
    listModels: async () => [{ id: "m", sizeBytes: SIZE }],
    capabilities: () => CAPS,
    chat: async function* () {},
    loaded: async () => resident,
  };
}

async function service(gpu: GpuStatus | null, resident: ResidentModel[] = []) {
  const svc = createEnginesService({
    providers: new Map([["ollama", fakeProvider(resident)]]),
    scheduler: new EngineScheduler(1),
    gpu: async () => gpu,
    pendingGates: () => 0,
    log: createLogger({ level: "error", domain: "t", write: () => undefined }),
  });
  await svc.rescan(new AbortController().signal);
  return svc;
}

const signal = new AbortController().signal;
const need = estimateFootprintMb(SIZE);

describe("engines: swap estimate", () => {
  it("uses the size-based estimate until a real (>500 ms) load is measured", async () => {
    const svc = await service(null);
    expect(svc.estimateSwapMs("ollama", "m")).toBe(estimateLoadMs(SIZE));
    svc.recordLoad("ollama", "m", 500); // a warm model reports a few ms; 500 is not a load
    expect(svc.estimateSwapMs("ollama", "m")).toBe(estimateLoadMs(SIZE));
    svc.recordLoad("ollama", "m", 501);
    expect(svc.estimateSwapMs("ollama", "m")).toBe(501);
  });

  it("is zero for a model that is already loaded", async () => {
    const svc = await service(null, [{ provider: "ollama", model: "m" }]);
    await svc.status(signal);
    expect(svc.estimateSwapMs("ollama", "m")).toBe(0);
  });
});

describe("engines: GPU memory warning", () => {
  it("stays quiet exactly at the limit and warns one MB over it", async () => {
    const totalMb = 24_463;
    const fits = await service({ name: "g", usedMb: totalMb - OS_HEADROOM_MB - need, totalMb });
    expect(await fits.memoryWarning("ollama", "m", signal)).toBeNull();
    const over = await service({ name: "g", usedMb: totalMb - OS_HEADROOM_MB - need + 1, totalMb });
    expect(await over.memoryWarning("ollama", "m", signal)).toMatch(/needs about .* GB of GPU memory/);
  });

  it("counts memory held by other loaded models as available, since Ollama unloads them", async () => {
    const totalMb = 24_463;
    const otherBytes = 8 * 1024 * 1024 * 1024;
    const svc = await service({ name: "g", usedMb: 20_000, totalMb }, [{ provider: "ollama", model: "other", reportedVramBytes: otherBytes }]);
    expect(await svc.memoryWarning("ollama", "m", signal)).toBeNull();
  });

  it("says nothing without a GPU reading", async () => {
    expect(await (await service(null)).memoryWarning("ollama", "m", signal)).toBeNull();
  });
});

describe("engines: failures are logged with their cause", () => {
  const capture = () => {
    const lines: { level: string; event: string; context?: Record<string, unknown> }[] = [];
    return { lines, log: createLogger({ level: "info", domain: "t", write: (l) => lines.push(JSON.parse(l)) }) };
  };

  it("ends the start wait at once with the OS error when the engine executable can't launch", async () => {
    const { lines, log } = capture();
    const offline: ModelProvider = { ...fakeProvider(), detect: async () => ({ reachable: false, warnings: [] }) };
    const svc = createEnginesService({
      providers: new Map([["ollama", offline]]),
      scheduler: new EngineScheduler(1),
      gpu: async () => null,
      pendingGates: () => 0,
      log,
      launchers: { ollama: { exe: path.join(tmpdir(), "co-missing-engine", "ollama.exe"), args: ["serve"] } },
      spawner: detachedSpawner, // a real spawn of a path that doesn't exist: ENOENT from the OS
      startWaitMs: 10_000,
    });
    const started = Date.now();
    await expect(svc.start("ollama", signal)).rejects.toMatchObject({ code: "engine_error", message: expect.stringMatching(/couldn't be started/) });
    expect(Date.now() - started).toBeLessThan(5_000); // not the 10 s "may still be loading" timeout
    expect(lines.find((l) => l.event === "engine_launch_failed")).toMatchObject({ level: "ERROR", context: { engine: "ollama", err: { code: "ENOENT" } } });
    svc.dispose();
  });

  it("says why a reachable engine lists no models", async () => {
    const { lines, log } = capture();
    const broken: ModelProvider = { ...fakeProvider(), listModels: async () => { throw new Error("HTTP 500 from /api/tags"); } };
    const svc = createEnginesService({ providers: new Map([["ollama", broken]]), scheduler: new EngineScheduler(1), gpu: async () => null, pendingGates: () => 0, log });
    const scan = await svc.rescan(signal);
    expect(scan[0]).toMatchObject({ reachable: true, models: [] });
    expect(lines.find((l) => l.event === "engine_list_models_failed")).toMatchObject({ level: "WARN", context: { engine: "ollama", err: { message: "HTTP 500 from /api/tags" } } });
    svc.dispose();
  });
});

describe("Gemma 4 on a 24 GB card", () => {
  it("gets its full context, and a loaded size the engine can't mean is replaced by the file size", async () => {
    const pattern = Array.from({ length: 30 }, (_, i) => (i + 1) % 6 !== 0);
    const model_info = {
      "gemma4.block_count": 30,
      "gemma4.attention.head_count": 16,
      "gemma4.attention.head_count_kv": pattern.map((sliding) => (sliding ? 8 : 2)),
      "gemma4.attention.key_length": 512,
      "gemma4.attention.key_length_swa": 256,
      "gemma4.attention.sliding_window": 1_024,
      "gemma4.attention.sliding_window_pattern": pattern,
    };
    const models = [{ name: "gemma4:26b-a4b", size: 18.7e9, details: { parameter_size: "25.2B" } }, { name: "qwen3-embedding:0.6b", size: 6.4e8 }];
    const { app } = await bootApp({
      host: { gpu: async () => ({ name: "GPU", usedMb: 1_200, totalMb: 24_463 }) },
      ollama: (req, _body, res) => {
        const reply: Record<string, unknown> = {
          "/api/version": { version: "t" },
          "/api/tags": { models },
          "/api/ps": { models: [{ name: "gemma4:26b-a4b", size: 1.1e9, size_vram: 1.1e9, context_length: 32_768 }] },
          "/api/show": { model_info, capabilities: ["completion"] },
        };
        res.end(JSON.stringify(reply[req.url ?? ""] ?? {}));
      },
    });
    const signal = new AbortController().signal;
    await app.engines.rescan(signal);
    const status = await app.engines.status(signal);
    expect(status.resident[0]?.reportedVramBytes).toBe(18.7e9);
    expect(app.engines.defaultNumCtx("ollama", "gemma4:26b-a4b")).toBe(32_768);
  });
});
