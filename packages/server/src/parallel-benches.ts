import { DEFAULT_PARALLEL_SLOTS, computeKvCacheMb, type ModelRef } from "@co/core";
import { benchSlots } from "./delegation.ts";
import type { EnginesService } from "./engines.ts";

/** The context each parallel worker slot gets: the delegation worker cap. */
const SLOT_CTX = 16_384;

/** Slots the engine was configured with: Ollama's OLLAMA_NUM_PARALLEL, or llama.cpp's "parallel" launch preset. */
export function configuredSlots(provider: ModelRef["provider"], env: Readonly<Record<string, string | undefined>>): number {
  if (provider === "ollama") return Math.max(1, Math.floor(Number(env["OLLAMA_NUM_PARALLEL"] ?? "1")) || 1);
  if (provider === "llamacpp" && env["CO_LLAMACPP_PRESET"] === "parallel") {
    return Math.max(1, Math.floor(Number(env["CO_LLAMACPP_PARALLEL"] ?? DEFAULT_PARALLEL_SLOTS)) || 1);
  }
  return 1;
}

/** Parallel benches: configured slots, capped by how many more KV caches fit in free VRAM. */
export function parallelSlotsFor(ref: ModelRef, env: Readonly<Record<string, string | undefined>>, engines: EnginesService): number {
  const configured = configuredSlots(ref.provider, env);
  if (configured === 1) return 1;
  const gpu = engines.lastGpu();
  const info = engines.modelInfo(ref.provider, ref.model);
  const precision = (env["OLLAMA_KV_CACHE_TYPE"] ?? "").toLowerCase() === "q8_0" ? "q8_0" : "f16";
  const kvPerSlotMb = info?.architecture ? computeKvCacheMb(info.architecture, SLOT_CTX, 1, precision, info.sizeBytes) : null;
  return benchSlots({ configuredSlots: configured, freeVramMb: gpu ? gpu.totalMb - gpu.usedMb : null, kvPerSlotMb });
}
