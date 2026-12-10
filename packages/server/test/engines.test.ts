import { describe, expect, it } from "vitest";
import { estimateFootprintMb, estimateLoadMs, OS_HEADROOM_MB, type Capabilities, type GpuStatus, type ModelProvider, type ResidentModel } from "@co/core";
import { createEnginesService } from "../src/engines.ts";
import { createLogger } from "../src/log.ts";
import { EngineScheduler } from "../src/scheduler.ts";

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
