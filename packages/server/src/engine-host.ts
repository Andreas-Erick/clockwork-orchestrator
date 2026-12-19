import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError, LLAMACPP_PRESET_IDS, buildLlamaServerArgs, type CoTenancyStatus, type LlamaCppPresetId, type LlamaServerArgsOptions, type ProviderId } from "@co/core";

/**
 * OS-level helpers for local engines: which address an engine really listens on,
 * how to start installed engines safely, and workstation co-tenancy tuning ([SC] p.11, 19, 21–22).
 */

export interface Listener {
  readonly address: string;
  readonly port: number;
}

/** Parses `netstat -ano -p TCP` (Windows) into listening sockets. */
export function parseNetstat(stdout: string): Listener[] {
  const out: Listener[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    // Identify listeners by their empty remote peer, not the state word: Windows localizes it ("ABHÖREN",
    // "EN ESCUCHA", …) and the OEM codepage can mangle it, which made non-English systems report no listeners.
    if (cols.length < 4 || cols[0] !== "TCP" || !/^(?:0\.0\.0\.0|\[::\]|\*):(?:0|\*)$/.test(cols[2] ?? "")) continue;
    const local = cols[1] ?? "";
    const idx = local.lastIndexOf(":");
    const port = Number(local.slice(idx + 1));
    if (idx > 0 && Number.isInteger(port)) out.push({ address: local.slice(0, idx), port });
  }
  return out;
}

export function isAllInterfaces(address: string): boolean {
  return address === "0.0.0.0" || address === "[::]" || address === "::" || address === "*";
}

export type ListenProbe = (port: number, signal: AbortSignal) => Promise<Listener[]>;

export const netstatProbe: ListenProbe = (port, signal) =>
  new Promise((resolve) => {
    if (process.platform !== "win32") return resolve([]);
    execFile("netstat", ["-ano", "-p", "TCP"], { timeout: 3_000, windowsHide: true, signal }, (err, stdout) => {
      resolve(err ? [] : parseNetstat(stdout).filter((l) => l.port === port));
    });
  });

/** The exposure warning based on what the engine is actually bound to right now (not on env snapshots). */
export async function exposureWarning(label: string, baseUrl: string, probe: ListenProbe, signal: AbortSignal) {
  const url = new URL(baseUrl);
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return null;
  const listeners = await probe(Number(url.port || 80), signal);
  const open = listeners.find((l) => isAllInterfaces(l.address));
  if (!open) return null;
  return {
    code: "listening_on_all_interfaces",
    message: `${label} is listening on all network interfaces (${open.address}:${open.port}), so anyone on your network can use your models. It has no password.`,
    fix: label === "Ollama" ? "[Environment]::SetEnvironmentVariable('OLLAMA_HOST', $null, 'User')   (then quit and restart Ollama)" : `Bind ${label} to 127.0.0.1 in its settings.`,
  };
}

export interface LaunchSpec {
  readonly exe: string;
  readonly args: readonly string[];
}

/** A llama-server launch with one of the named presets (see core llamacpp-presets.ts for the README-sourced flags). */
export function llamaServerLaunch(exe: string, opts: LlamaServerArgsOptions): LaunchSpec {
  return { exe, args: buildLlamaServerArgs(opts) };
}

function isPresetId(v: string | undefined): v is LlamaCppPresetId {
  return v !== undefined && (LLAMACPP_PRESET_IDS as readonly string[]).includes(v);
}

/**
 * Known install locations on Windows. vLLM runs under Linux/WSL, so it is started manually. llama.cpp needs a model
 * path, so it is startable only when CO_LLAMACPP_EXE and CO_LLAMACPP_MODEL are set (CO_LLAMACPP_PRESET picks the
 * preset, CO_LLAMACPP_SLOT_SAVE_PATH enables prompt-cache save/restore).
 */
export function findLaunchers(env: Readonly<Record<string, string | undefined>>, exists: (p: string) => boolean = existsSync): Partial<Record<ProviderId, LaunchSpec>> {
  const found: Partial<Record<ProviderId, LaunchSpec>> = {};
  const local = env["LOCALAPPDATA"];
  const home = env["USERPROFILE"];
  if (local) {
    const trayApp = path.join(local, "Programs", "Ollama", "ollama app.exe");
    if (exists(trayApp)) found.ollama = { exe: trayApp, args: [] };
  }
  if (home) {
    const lms = path.join(home, ".lmstudio", "bin", "lms.exe");
    if (exists(lms)) found.lmstudio = { exe: lms, args: ["server", "start"] };
  }
  const llamaExe = env["CO_LLAMACPP_EXE"];
  const llamaModel = env["CO_LLAMACPP_MODEL"];
  if (llamaExe && llamaModel && exists(llamaExe)) {
    const preset = env["CO_LLAMACPP_PRESET"];
    const port = Number(URL.parse(env["CO_LLAMACPP_URL"] ?? "")?.port || 8080);
    const slotSavePath = env["CO_LLAMACPP_SLOT_SAVE_PATH"];
    found.llamacpp = llamaServerLaunch(llamaExe, {
      preset: isPresetId(preset) ? preset : "standard",
      model: llamaModel,
      port,
      ...(slotSavePath ? { slotSavePath } : {}),
    });
  }
  return found;
}

/**
 * Environment for a launched engine. Drops an OLLAMA_HOST that binds all interfaces: starting an
 * engine from this app must never expose it to the network (the server's env may also be stale).
 */
export function launchEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  const host = out["OLLAMA_HOST"]?.replace(/^https?:\/\//, "").replace(/:\d+$/, "");
  if (host !== undefined && isAllInterfaces(host)) delete out["OLLAMA_HOST"];
  return out;
}

/**
 * Workstation co-tenancy environment ([SC] p.19; research 4.3):
 * Forces Flash Attention + 8-bit KV cache (halving KV VRAM with <0.1 perplexity delta),
 * single-slot execution, and 1 GiB desktop compositor headroom when launching Ollama.
 */
export function workstationLaunchEnv(id: ProviderId, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned = launchEnv(env);
  if (id !== "ollama") return cleaned;
  return {
    OLLAMA_FLASH_ATTENTION: "1",
    OLLAMA_KV_CACHE_TYPE: "q8_0",
    OLLAMA_NUM_PARALLEL: "1",
    // Two, so a small search model stays loaded beside the chat model. The scheduler still runs one chat model at a time.
    OLLAMA_MAX_LOADED_MODELS: "2",
    OLLAMA_GPU_OVERHEAD: "1073741824",
    // Local only: no cloud models. Set OLLAMA_NO_CLOUD=0 yourself to allow them.
    OLLAMA_NO_CLOUD: "1",
    ...cleaned,
  };
}

/** Audits environment and GPU pressure for co-tenancy hazards ([SC] p.11, 19, 22). */
export function evaluateCoTenancy(
  env: Readonly<Record<string, string | undefined>>,
  opts: { runnerPriorityOptimized: boolean; spilloverDetected: boolean },
): CoTenancyStatus {
  const kvType = (env["OLLAMA_KV_CACHE_TYPE"] ?? "").toLowerCase();
  const kvCacheQuantized = kvType === "q8_0" || kvType === "fp8";
  const flashAttentionEnabled = env["OLLAMA_FLASH_ATTENTION"] === "1" || env["OLLAMA_FLASH_ATTENTION"]?.toLowerCase() === "true";
  const recommendations: string[] = [];

  if (!kvCacheQuantized || !flashAttentionEnabled) {
    recommendations.push(
      "Set OLLAMA_FLASH_ATTENTION=1 and OLLAMA_KV_CACHE_TYPE=q8_0 to halve KV cache VRAM with virtually zero quality loss.",
    );
  }
  const parallel = Number(env["OLLAMA_NUM_PARALLEL"] ?? "1");
  if (Number.isFinite(parallel) && parallel > 1) {
    recommendations.push(
      `OLLAMA_NUM_PARALLEL=${parallel} multiplies KV cache memory ${parallel}x. Set it to 1 on a single-user 24 GB workstation.`,
    );
  }
  if (opts.spilloverDetected) {
    recommendations.push(
      "GPU memory reached >98% capacity (Windows WDDM Shared GPU Memory spillover risk, 3–5x slower prompts). Lower context length or close GPU-heavy apps.",
    );
  }
  if (process.platform === "win32" && !opts.runnerPriorityOptimized) {
    recommendations.push(
      "Ollama launches its Windows runner at AboveNormal priority. Enable Smooth Desktop Shield to demote it to BelowNormal and reserve OS CPU cores.",
    );
  }

  return {
    kvCacheQuantized,
    flashAttentionEnabled,
    runnerPriorityOptimized: opts.runnerPriorityOptimized,
    spilloverDetected: opts.spilloverDetected,
    recommendations,
  };
}

/**
 * Computes a processor affinity bitmask leaving 2 logical cores free for Windows dwm.exe and foreground apps ([SC] p.21–22).
 */
export function computeSafeAffinityMask(logicalCores: number): number {
  const total = Math.min(30, Math.max(2, logicalCores));
  if (total <= 4) return (1 << total) - 1;
  const keepForInference = Math.max(2, total - 2);
  return (1 << keepForInference) - 1;
}

export interface CoTenancyShieldResult {
  readonly adjustedProcesses: number;
  readonly affinityMaskHex: string;
  readonly message: string;
}

/**
 * Demotes active local inference runners (ollama_llama_server, llama-server) to BelowNormal priority
 * and applies CPU core affinity on Windows 11, avoiding the Job Object hard-CPU-cap barrier trap ([SC] p.22).
 */
export function applyWindowsCoTenancyShield(signal: AbortSignal): Promise<CoTenancyShieldResult> {
  const mask = computeSafeAffinityMask(os.cpus().length || 8);
  const hex = `0x${mask.toString(16).toUpperCase()}`;
  if (process.platform !== "win32") {
    return Promise.resolve({
      adjustedProcesses: 0,
      affinityMaskHex: hex,
      message: "Process priority tuning is Windows-specific; engine environment flags are active.",
    });
  }
  const script = [
    "$count = 0;",
    "Get-Process ollama_llama_server, llama-server -ErrorAction SilentlyContinue | ForEach-Object {",
    "  $_.PriorityClass = 'BelowNormal';",
    `  $_.ProcessorAffinity = [IntPtr]${mask};`,
    "  $count++;",
    "};",
    "Write-Output $count",
  ].join(" ");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { timeout: 4_000, windowsHide: true, signal },
      (err, stdout) => {
        const adjusted = err ? 0 : Number.parseInt(stdout.trim(), 10) || 0;
        resolve({
          adjustedProcesses: adjusted,
          affinityMaskHex: hex,
          message:
            adjusted > 0
              ? `Demoted ${adjusted} active inference runner process${adjusted === 1 ? "" : "es"} to BelowNormal priority (affinity ${hex}).`
              : "Smooth Desktop Shield armed. Runner processes will be tuned once a model loads into memory.",
        });
      },
    );
  });
}

/** `onError` receives an OS-level launch failure (ENOENT, EACCES, EPERM) that would otherwise vanish. */
export type Spawner = (spec: LaunchSpec, env: NodeJS.ProcessEnv, onError?: (err: Error) => void) => void;

export const detachedSpawner: Spawner = (spec, env, onError) => {
  const child = spawn(spec.exe, [...spec.args], { detached: true, stdio: "ignore", windowsHide: true, env, shell: false });
  child.on("error", (err) => onError?.(err));
  child.unref();
};

export function launch(spec: LaunchSpec | undefined, spawner: Spawner, env: NodeJS.ProcessEnv, onError?: (err: Error) => void): void {
  if (!spec) throw new AppError("validation_failed", "This engine isn't installed in a known location, so start it yourself.");
  spawner(spec, launchEnv(env), onError);
}
