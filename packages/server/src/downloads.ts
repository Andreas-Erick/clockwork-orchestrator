import { randomUUID } from "node:crypto";
import { statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AppError, fitsInVram, isAbortError, isCloudModelName, type Download, type GpuStatus, type ProviderId } from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";

const MAX_FINISHED_KEPT = 20;
const SPEED_SMOOTHING = 0.3;
const EMIT_EVERY_MS = 250;

export interface DownloadsService {
  start(provider: ProviderId, model: string): Download;
  cancel(id: string): void;
  list(): Download[];
  subscribe(listener: (downloads: Download[]) => void): () => void;
  dispose(): void;
}

/** Where Ollama keeps models, for the free-disk check ([SC]-style headroom before a large write). */
function modelsDir(env: Readonly<Record<string, string | undefined>>): string {
  return env["OLLAMA_MODELS"] || path.join(os.homedir(), ".ollama", "models");
}

/**
 * Server-owned downloads: they keep going when the UI closes, one per model, cancellable.
 * Progress is the sum over layers; speed is smoothed so the estimate doesn't jump around.
 */
export function createDownloadsService(deps: {
  engines: EnginesService;
  gpu: (signal: AbortSignal) => Promise<GpuStatus | null>;
  env: Readonly<Record<string, string | undefined>>;
  log: Logger;
}): DownloadsService {
  const downloads = new Map<string, Download>();
  const controllers = new Map<string, AbortController>();
  const listeners = new Set<(d: Download[]) => void>();
  let emitTimer: NodeJS.Timeout | undefined;

  const list = () => [...downloads.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const emitNow = () => {
    clearTimeout(emitTimer);
    emitTimer = undefined;
    const snapshot = list();
    for (const l of listeners) l(snapshot);
  };
  const emitSoon = () => {
    emitTimer ??= setTimeout(emitNow, EMIT_EVERY_MS);
  };
  const update = (id: string, patch: Partial<Download>, immediate = false) => {
    const current = downloads.get(id);
    if (!current) return;
    downloads.set(id, { ...current, ...patch });
    if (immediate) emitNow();
    else emitSoon();
  };
  const prune = () => {
    const finished = list().filter((d) => d.finishedAt !== null);
    for (const d of finished.slice(MAX_FINISHED_KEPT)) downloads.delete(d.id);
  };

  async function warningsFor(model: string, totalBytes: number, signal: AbortSignal): Promise<string[]> {
    const warnings: string[] = [];
    const gpu = await deps.gpu(signal).catch(() => null);
    if (gpu && !fitsInVram(totalBytes, gpu.totalMb)) {
      warnings.push(`${model} is about ${(totalBytes / 1e9).toFixed(1)} GB, too big for your ${(gpu.totalMb / 1024).toFixed(0)} GB of GPU memory. It will run partly from system RAM, which is much slower.`);
    }
    const disk = await statfs(modelsDir(deps.env)).catch(() => statfs(os.homedir()).catch(() => null));
    if (disk) {
      const freeBytes = disk.bavail * disk.bsize;
      if (freeBytes < totalBytes * 1.1) warnings.push(`Only ${(freeBytes / 1e9).toFixed(1)} GB of disk space is free; this download needs about ${(totalBytes / 1e9).toFixed(1)} GB.`);
    }
    return warnings;
  }

  async function run(id: string, provider: ProviderId, model: string, signal: AbortSignal): Promise<void> {
    const engine = deps.engines.provider(provider);
    if (!engine?.pull) throw new AppError("validation_failed", "This engine can't download models.");
    const layers = new Map<string, { total: number; completed: number }>();
    let lastBytes = 0;
    let lastAt = Date.now();
    let speed: number | null = null;
    let warned = false;

    for await (const p of engine.pull(model, signal)) {
      if (p.digest && p.totalBytes !== undefined) {
        layers.set(p.digest, { total: p.totalBytes, completed: p.completedBytes ?? layers.get(p.digest)?.completed ?? 0 });
      }
      const total = [...layers.values()].reduce((s, l) => s + l.total, 0);
      const completed = [...layers.values()].reduce((s, l) => s + l.completed, 0);
      const now = Date.now();
      if (now - lastAt >= 1000) {
        const instant = ((completed - lastBytes) * 1000) / (now - lastAt);
        speed = speed === null ? instant : speed + SPEED_SMOOTHING * (instant - speed);
        lastBytes = completed;
        lastAt = now;
      }
      const status = p.status.startsWith("verifying") || p.status.startsWith("writing") ? "verifying" : layers.size > 0 ? "downloading" : "starting";
      update(id, { status, totalBytes: total || null, completedBytes: completed, bytesPerSec: speed !== null ? Math.max(0, speed) : null });
      // Warn once the size is known (the biggest layer arrives first).
      if (!warned && total > 0) {
        warned = true;
        const warnings = await warningsFor(model, total, signal);
        if (warnings.length) update(id, { warnings }, true);
      }
    }
  }

  return {
    start(provider, model) {
      const existing = [...downloads.values()].find((d) => d.provider === provider && d.model === model && d.finishedAt === null);
      if (existing) return existing;
      if (!deps.engines.provider(provider)?.pull) throw new AppError("validation_failed", "This engine can't download models from the app. Use the engine's own tools.");
      const id = randomUUID();
      const download: Download = {
        id, provider, model, status: "starting", completedBytes: 0, totalBytes: null, bytesPerSec: null,
        warnings: provider === "ollama" && isCloudModelName(model) ? [`${model} runs on Ollama's servers: what you send to it leaves this PC. Clockwork never picks it by itself and won't use it with files, folders, email or tasks.`] : [], error: null, startedAt: new Date().toISOString(), finishedAt: null,
      };
      downloads.set(id, download);
      const ac = new AbortController();
      controllers.set(id, ac);
      const log = deps.log.child({ downloadId: id });
      log.info("model_download_started", { provider, model });
      void run(id, provider, model, ac.signal)
        .then(async () => {
          update(id, { status: "done", finishedAt: new Date().toISOString(), bytesPerSec: null }, true);
          log.info("model_download_finished", { model });
          await deps.engines.rescan(AbortSignal.timeout(5_000)).catch(() => undefined);
          emitNow();
        })
        .catch((err: unknown) => {
          if (ac.signal.aborted || isAbortError(err)) {
            update(id, { status: "cancelled", finishedAt: new Date().toISOString(), bytesPerSec: null }, true);
            return;
          }
          const message = err instanceof AppError ? err.message : "The download failed.";
          log.warn("model_download_failed", { model, err });
          update(id, { status: "failed", error: message, finishedAt: new Date().toISOString(), bytesPerSec: null }, true);
        })
        .finally(() => {
          controllers.delete(id);
          prune();
        });
      emitNow();
      return download;
    },
    cancel(id) {
      const ac = controllers.get(id);
      if (!ac) throw new AppError("conflict", downloads.has(id) ? "This download has already finished." : "That download doesn't exist.");
      ac.abort();
    },
    list,
    subscribe(listener) {
      listeners.add(listener);
      listener(list());
      return () => listeners.delete(listener);
    },
    dispose() {
      clearTimeout(emitTimer);
      for (const ac of controllers.values()) ac.abort();
      listeners.clear();
    },
  };
}
