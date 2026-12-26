import {
  AppError,
  OS_HEADROOM_MB,
  PS_UNDER_REPORT_FACTOR,
  computeVramBreakdown,
  estimateFootprintMb,
  estimateLoadMs,
  inferModelDiagnostics,
  isEmbeddingModelName,
  pickEmbeddingModel,
  type EngineStatus,
  type GpuStatus,
  type ModelArchitecture,
  type ModelInfo,
  type ModelProvider,
  type ProviderId,
  type ProviderStatus,
  type ResidentModel,
} from "@co/core";
import type { Logger } from "./log.ts";
import {
  applyWindowsCoTenancyShield,
  evaluateCoTenancy,
  exposureWarning,
  launch,
  workstationLaunchEnv,
  type CoTenancyShieldResult,
  type LaunchSpec,
  type ListenProbe,
  type Spawner,
} from "./engine-host.ts";
import type { EngineScheduler } from "./scheduler.ts";

const STATUS_POLL_MS = 2_000;
const START_WAIT_MS = 30_000;
const START_POLL_MS = 500;
const DEFAULT_CTX_LARGE = 32_768;
const DEFAULT_CTX_SMALL = 16_384;
const LARGE_MODEL_BYTES = 12e9;

export interface EnginesService {
  providers(): readonly ModelProvider[];
  provider(id: ProviderId): ModelProvider | undefined;
  /** Probes every backend in parallel; never throws. */
  rescan(signal: AbortSignal): Promise<ProviderStatus[]>;
  /** Starts an installed engine with workstation co-tenancy defaults and waits until it answers. */
  start(id: ProviderId, signal: AbortSignal): Promise<ProviderStatus[]>;
  /** Applies Windows 11 BelowNormal / P-core affinity shield to active runner processes. */
  applyCoTenancyShield(signal: AbortSignal): Promise<CoTenancyShieldResult>;
  lastScan(): ProviderStatus[];
  /** The most recent GPU reading, or null before the first poll or without a GPU. */
  lastGpu(): GpuStatus | null;
  modelInfo(provider: ProviderId, model: string): ModelInfo | undefined;
  defaultNumCtx(provider: ProviderId, model: string): number;
  /** Estimated ms to load `model`, or 0 when it is already resident or the backend manages loading itself. */
  estimateSwapMs(provider: ProviderId, model: string): number;
  recordLoad(provider: ProviderId, model: string, loadDurationMs: number): void;
  recordPrefillSpeed(provider: ProviderId, model: string, prefillTokPerSec: number): void;
  /** Warns when loading would overflow GPU memory into shared system RAM ([SC] p.11). */
  memoryWarning(provider: ProviderId, model: string, signal: AbortSignal): Promise<string | null>;
  setSwap(swap: EngineStatus["swap"]): void;
  /** Pushes a fresh status to subscribers (e.g. when approvals change). */
  notify(): void;
  subscribe(listener: (status: EngineStatus) => void): () => void;
  status(signal: AbortSignal): Promise<EngineStatus>;
  dispose(): void;
}

export function createEnginesService(deps: {
  providers: ReadonlyMap<ProviderId, ModelProvider>;
  scheduler: EngineScheduler;
  gpu: (signal: AbortSignal) => Promise<GpuStatus | null>;
  pendingGates: () => number;
  /** Proposals set aside for review (ADR-0030). */
  toReview?: () => number;
  log: Logger;
  launchers?: Partial<Record<ProviderId, LaunchSpec>>;
  spawner?: Spawner;
  listenProbe?: ListenProbe;
  env?: NodeJS.ProcessEnv;
  startWaitMs?: number;
}): EnginesService {
  const launchers = deps.launchers ?? {};
  const startWaitMs = deps.startWaitMs ?? START_WAIT_MS;
  const hostEnv = deps.env ?? process.env;
  let scan: ProviderStatus[] = [];
  let resident: ResidentModel[] = [];
  let lastGpu: GpuStatus | null = null;
  let swap: EngineStatus["swap"] = null;
  let runnerPriorityOptimized = false;
  let launchedWithWorkstationProfile = false;
  const measuredLoadMs = new Map<string, number>();
  const measuredFootprintMb = new Map<string, number>();
  const peakPrefillTokPerSec = new Map<string, number>();
  const latestPrefillTokPerSec = new Map<string, number>();
  const archCache = new Map<string, ModelArchitecture | null>();
  const listeners = new Set<(s: EngineStatus) => void>();
  let pollTimer: NodeJS.Timeout | undefined;
  let lastJson = "";
  const pollAbort = new AbortController();

  const key = (p: ProviderId, m: string) => `${p}\u0000${m}`;

  function effectiveKvPrecision(): "f16" | "q8_0" | "fp8" {
    if (launchedWithWorkstationProfile) return "q8_0";
    const raw = (hostEnv["OLLAMA_KV_CACHE_TYPE"] ?? "").toLowerCase();
    if (raw === "fp8") return "fp8";
    if (raw === "q8_0") return "q8_0";
    return "f16";
  }

  /** GPU memory the installed search model takes while it stays loaded beside the chat model. */
  function embedderMb(): number {
    const installed = scan.filter((s) => s.reachable && deps.providers.get(s.id)?.embed).flatMap((s) => s.models.map((m) => ({ provider: s.id, model: m.id, sizeBytes: m.sizeBytes, remote: m.remote })));
    const embedder = pickEmbeddingModel(installed);
    return embedder ? (measuredFootprintMb.get(key(embedder.provider, embedder.model)) ?? estimateFootprintMb(embedder.sizeBytes ?? 6e8)) : 0;
  }

  async function enrichModels(p: ModelProvider, models: readonly ModelInfo[], signal: AbortSignal): Promise<ModelInfo[]> {
    return Promise.all(
      models.map(async (m): Promise<ModelInfo> => {
        const k = key(p.id, m.id);
        let arch = archCache.get(k);
        if (arch === undefined && p.showModel) {
          arch = await p.showModel(m.id, signal).catch(() => null);
          archCache.set(k, arch);
        }
        const diag = inferModelDiagnostics(m.id, m.sizeBytes, m.parameterSize, arch ?? undefined);
        return {
          ...m,
          ...(diag.quantization ? { quantization: diag.quantization } : {}),
          ...(diag.bitsPerWeight !== undefined ? { bitsPerWeight: diag.bitsPerWeight } : {}),
          ...(arch?.capabilities?.length ? { capabilities: arch.capabilities } : {}),
          ...(arch ? { architecture: arch } : {}),
          rulerEffectiveCtx: diag.rulerEffectiveCtx,
          ...(diag.qualityWarnings.length ? { qualityWarnings: diag.qualityWarnings } : {}),
          ...(diag.isEmbeddingOnly ? { isEmbeddingOnly: true } : {}),
        };
      }),
    );
  }

  /**
   * Ollama reports some loaded models (Gemma 4 26B) at a fraction of their size. A loaded model can't be smaller than
   * its file, so such a report is replaced by the file size. A model partly in system memory reports its full total.
   */
  function withPlausibleSize(r: ResidentModel): ResidentModel {
    const fileBytes = scan.find((s) => s.id === r.provider)?.models.find((m) => m.id === r.model)?.sizeBytes;
    return fileBytes && r.reportedTotalBytes !== undefined && r.reportedTotalBytes < fileBytes / 2 ? { ...r, reportedVramBytes: fileBytes, reportedTotalBytes: fileBytes } : r;
  }

  async function readResident(signal: AbortSignal): Promise<ResidentModel[]> {
    const reachable = scan.filter((s) => s.reachable).map((s) => deps.providers.get(s.id));
    const results = await Promise.allSettled(reachable.map((p) => (p?.loaded ? p.loaded(signal) : Promise.resolve([]))));
    const list = results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])).map(withPlausibleSize);
    for (const r of list) {
      if (r.reportedVramBytes) measuredFootprintMb.set(key(r.provider, r.model), Math.round((r.reportedVramBytes * PS_UNDER_REPORT_FACTOR) / (1024 * 1024)));
    }
    return list;
  }

  function detectSpillover(gpu: GpuStatus | null, res: readonly ResidentModel[]): boolean {
    if (!gpu || res.length === 0) return false;
    if (gpu.usedMb / gpu.totalMb > 0.985) return true;
    for (const r of res) {
      const k = key(r.provider, r.model);
      const peak = peakPrefillTokPerSec.get(k);
      const latest = latestPrefillTokPerSec.get(k);
      // [SC] p.11: WDDM Shared GPU Memory spillover plunges prompt prefill speed 3x–5x.
      if (peak !== undefined && latest !== undefined && peak > 200 && latest < peak / 3) return true;
    }
    return false;
  }

  async function status(signal: AbortSignal): Promise<EngineStatus> {
    const [gpu, res] = await Promise.all([deps.gpu(signal), readResident(signal)]);
    resident = res;
    lastGpu = gpu;
    const q = deps.scheduler.snapshot();
    const spillover = detectSpillover(gpu, resident);
    // The search model may sit beside the chat model; the memory breakdown is about the chat model.
    const activeRes = resident.find((r) => !isEmbeddingModelName(r.model)) ?? resident[0];
    const activeInfo = activeRes ? scan.find((s) => s.id === activeRes.provider)?.models.find((m) => m.id === activeRes.model) : undefined;
    const vramBreakdown =
      gpu && (activeRes || activeInfo)
        ? computeVramBreakdown({
            sizeBytes: activeInfo?.sizeBytes,
            arch: activeInfo?.architecture,
            numCtx: activeRes?.numCtx ?? (activeRes ? service.defaultNumCtx(activeRes.provider, activeRes.model) : DEFAULT_CTX_SMALL),
            gpuTotalMb: gpu.totalMb,
            gpuUsedMb: gpu.usedMb,
            residentVramBytes: activeRes?.reportedVramBytes,
            kvPrecision: effectiveKvPrecision(),
          })
        : null;
    const effectiveEnv = launchedWithWorkstationProfile
      ? { ...hostEnv, OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0", OLLAMA_NUM_PARALLEL: "1" }
      : hostEnv;
    const coTenancy = gpu ? evaluateCoTenancy(effectiveEnv, { runnerPriorityOptimized, spilloverDetected: spillover }) : undefined;

    return {
      resident,
      gpu,
      queueDepth: q.depth,
      pendingGates: deps.pendingGates(),
      toReview: deps.toReview?.() ?? 0,
      activeRequest: q.active ? { provider: q.active.provider, model: q.active.label, startedAt: q.active.startedAt } : null,
      swap,
      ...(vramBreakdown ? { vramBreakdown } : {}),
      ...(coTenancy ? { coTenancy } : {}),
    };
  }

  async function tick(): Promise<void> {
    try {
      const s = await status(pollAbort.signal);
      const json = JSON.stringify(s);
      if (json !== lastJson) {
        lastJson = json;
        for (const l of listeners) l(s);
      }
    } catch (err) {
      deps.log.warn("engine_status_poll_failed", { err });
    }
  }

  function schedule(): void {
    if (listeners.size === 0 || pollTimer) return;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void tick().finally(schedule);
    }, STATUS_POLL_MS);
  }

  const unsubscribeScheduler = deps.scheduler.onChange(() => {
    if (listeners.size > 0) void tick();
  });

  const service: EnginesService = {
    providers: () => [...deps.providers.values()],
    provider: (id) => deps.providers.get(id),

    async rescan(signal) {
      const started = Date.now();
      const entries = [...deps.providers.values()];
      const results = await Promise.allSettled(
        entries.map(async (p): Promise<ProviderStatus> => {
          const d = await p.detect(signal);
          const rawModels = d.reachable
            ? await p.listModels(signal).catch((err: unknown) => {
                // Otherwise a reachable engine with a failing model list just shows "0 models" with no reason.
                if (!signal.aborted) deps.log.warn("engine_list_models_failed", { engine: p.id, baseUrl: p.baseUrl, err });
                return [];
              })
            : [];
          const models = d.reachable ? await enrichModels(p, rawModels, signal) : [];
          const exposed = d.reachable && deps.listenProbe ? await exposureWarning(p.label, p.baseUrl, deps.listenProbe, signal).catch(() => null) : null;
          const extraWarnings: { code: string; message: string; fix?: string }[] = [];
          if (d.reachable && p.id === "ollama" && deps.listenProbe) {
            const kv = (hostEnv["OLLAMA_KV_CACHE_TYPE"] ?? "").toLowerCase();
            if (!launchedWithWorkstationProfile && kv !== "q8_0" && kv !== "fp8") {
              extraWarnings.push({
                code: "unquantized_kv_cache",
                message: "Ollama uses more graphics memory than it needs in long chats. To fix it, quit Ollama and start it from Clockwork. The command below does the same for every start.",
                fix: "[Environment]::SetEnvironmentVariable('OLLAMA_FLASH_ATTENTION', '1', 'User'); [Environment]::SetEnvironmentVariable('OLLAMA_KV_CACHE_TYPE', 'q8_0', 'User')   (then restart Ollama)",
              });
            }
          }
          return {
            id: p.id,
            label: p.label,
            baseUrl: p.baseUrl,
            reachable: d.reachable,
            ...(d.version ? { version: d.version } : {}),
            models,
            canPull: p.pull !== undefined,
            canStart: launchers[p.id] !== undefined,
            warnings: [...d.warnings, ...(exposed ? [exposed] : []), ...extraWarnings],
          };
        }),
      );
      const before = scan.filter((s) => s.reachable).map((s) => s.id).join();
      scan = results.map((r, i) =>
        r.status === "fulfilled"
          ? r.value
          : { id: entries[i]!.id, label: entries[i]!.label, baseUrl: entries[i]!.baseUrl, reachable: false, models: [], canPull: entries[i]!.pull !== undefined, canStart: launchers[entries[i]!.id] !== undefined, warnings: [] },
      );
      results.forEach((r, i) => {
        if (r.status === "rejected" && !signal.aborted) deps.log.warn("engine_detect_failed", { engine: entries[i]!.id, err: r.reason });
      });
      // During setup this runs every few seconds, so only a change is worth a line in the log.
      const reachable = scan.filter((s) => s.reachable).map((s) => s.id);
      deps.log[reachable.join() === before ? "debug" : "info"]("engines_scanned", { durationMs: Date.now() - started, reachable });
      return scan;
    },

    async start(id, signal) {
      const p = deps.providers.get(id);
      if (!p) throw new AppError("not_found", `Unknown engine "${id}".`);
      if ((await p.detect(signal)).reachable) return service.rescan(signal);
      // A failed launch (missing exe, permissions) ends the wait at once with the OS error, instead of a
      // misleading "may still be loading" timeout with nothing in the log.
      let launchError: Error | null = null;
      launch(launchers[id], deps.spawner ?? (() => undefined), workstationLaunchEnv(id, hostEnv), (err) => {
        launchError = err;
        deps.log.error("engine_launch_failed", { engine: id, exe: launchers[id]?.exe, err });
      });
      if (id === "ollama") launchedWithWorkstationProfile = true;
      deps.log.info("engine_start_requested", { engine: id, workstationProfile: id === "ollama" });
      const deadline = Date.now() + startWaitMs;
      while (Date.now() < deadline && !signal.aborted) {
        await new Promise((r) => setTimeout(r, START_POLL_MS));
        const failed = launchError as Error | null;
        if (failed) throw new AppError("engine_error", `${p.label} couldn't be started: ${failed.message}`, { cause: failed });
        if ((await p.detect(signal)).reachable) return service.rescan(signal);
      }
      throw new AppError("timeout", `${p.label} didn't answer within ${Math.round(startWaitMs / 1000)} s after starting. It may still be loading; press Rescan in a moment.`);
    },

    async applyCoTenancyShield(signal) {
      const res = await applyWindowsCoTenancyShield(signal);
      runnerPriorityOptimized = true;
      if (listeners.size > 0) void tick();
      return res;
    },

    lastScan: () => scan,
    lastGpu: () => lastGpu,

    modelInfo(provider, model) {
      return scan.find((s) => s.id === provider)?.models.find((m) => m.id === model);
    },

    defaultNumCtx(provider, model) {
      const info = service.modelInfo(provider, model);
      const loaded = resident.find((r) => r.provider === provider && r.model === model)?.numCtx ?? 0;
      const base = info?.rulerEffectiveCtx ?? ((info?.sizeBytes ?? 0) > LARGE_MODEL_BYTES ? DEFAULT_CTX_LARGE : DEFAULT_CTX_SMALL);
      if (!lastGpu || !info?.sizeBytes) return base;
      // Step down context before triggering silent Windows WDDM Shared GPU Memory spillover ([SC] p.11, 15).
      for (const candidate of [base, 16_384, 8_192]) {
        if (candidate > base) continue;
        const breakdown = computeVramBreakdown({
          sizeBytes: info.sizeBytes,
          arch: info.architecture,
          numCtx: candidate,
          gpuTotalMb: lastGpu.totalMb,
          gpuUsedMb: Math.min(lastGpu.usedMb, OS_HEADROOM_MB) + embedderMb(),
          kvPrecision: effectiveKvPrecision(),
        });
        // Already loaded with more: asking for less would restart the model and lose its prompt cache.
        if (!breakdown.spilloverRisk) return loaded > candidate && loaded <= base ? loaded : candidate;
      }
      return loaded > 8_192 && loaded <= base ? loaded : 8_192;
    },

    estimateSwapMs(provider, model) {
      const p = deps.providers.get(provider);
      if (!p?.capabilities(model).loadUnload) return 0;
      if (service.modelInfo(provider, model)?.remote) return 0;
      if (resident.some((r) => r.provider === provider && r.model === model)) return 0;
      const measured = measuredLoadMs.get(key(provider, model));
      if (measured !== undefined) return Math.round(measured);
      return estimateLoadMs(service.modelInfo(provider, model)?.sizeBytes);
    },

    recordLoad(provider, model, loadDurationMs) {
      if (loadDurationMs > 500) measuredLoadMs.set(key(provider, model), loadDurationMs);
    },

    recordPrefillSpeed(provider, model, prefillTokPerSec) {
      if (!Number.isFinite(prefillTokPerSec) || prefillTokPerSec <= 0) return;
      const k = key(provider, model);
      latestPrefillTokPerSec.set(k, prefillTokPerSec);
      const prevPeak = peakPrefillTokPerSec.get(k) ?? 0;
      if (prefillTokPerSec > prevPeak) peakPrefillTokPerSec.set(k, prefillTokPerSec);
    },

    async memoryWarning(provider, model, signal) {
      const p = deps.providers.get(provider);
      if (!p?.capabilities(model).loadUnload) return null;
      const [gpu, res] = await Promise.all([deps.gpu(signal), readResident(signal)]);
      resident = res;
      lastGpu = gpu;
      if (!gpu || resident.some((r) => r.provider === provider && r.model === model)) return null;
      const info = service.modelInfo(provider, model);
      const needMb =
        measuredFootprintMb.get(key(provider, model)) ??
        (info?.architecture?.layers
          ? computeVramBreakdown({
              sizeBytes: info.sizeBytes,
              arch: info.architecture,
              numCtx: service.defaultNumCtx(provider, model),
              gpuTotalMb: gpu.totalMb,
              gpuUsedMb: OS_HEADROOM_MB,
              kvPrecision: effectiveKvPrecision(),
            }).weightsMb +
            computeVramBreakdown({
              sizeBytes: info.sizeBytes,
              arch: info.architecture,
              numCtx: service.defaultNumCtx(provider, model),
              gpuTotalMb: gpu.totalMb,
              gpuUsedMb: OS_HEADROOM_MB,
              kvPrecision: effectiveKvPrecision(),
            }).kvCacheMb +
            768
          : estimateFootprintMb(info?.sizeBytes));
      // Loading a chat model replaces the loaded chat model; the search model stays.
      const freedMb = resident.filter((r) => !isEmbeddingModelName(r.model)).reduce((sum, r) => sum + ((r.reportedVramBytes ?? 0) * PS_UNDER_REPORT_FACTOR) / (1024 * 1024), 0);
      const availableMb = gpu.totalMb - Math.max(0, gpu.usedMb - freedMb) - OS_HEADROOM_MB;
      if (needMb <= availableMb) return null;
      const gb = (mb: number) => (mb / 1024).toFixed(1);
      return `${model} needs about ${gb(needMb)} GB of GPU memory, but only about ${gb(Math.max(0, availableMb))} GB is free. Windows will spill the rest into system RAM, which makes prompts 3–5× slower. Close other GPU-heavy apps or pick a smaller model.`;
    },

    setSwap(next) {
      if (next === swap) return; // chat clears it on every word of the reply
      swap = next;
      if (listeners.size > 0) void tick();
    },

    notify() {
      if (listeners.size > 0) void tick();
    },

    subscribe(listener) {
      listeners.add(listener);
      if (lastJson) listener(JSON.parse(lastJson) as EngineStatus);
      void tick();
      schedule();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && pollTimer) {
          clearTimeout(pollTimer);
          pollTimer = undefined;
        }
      };
    },

    status,

    dispose() {
      unsubscribeScheduler();
      pollAbort.abort();
      if (pollTimer) clearTimeout(pollTimer);
      listeners.clear();
    },
  };
  return service;
}
