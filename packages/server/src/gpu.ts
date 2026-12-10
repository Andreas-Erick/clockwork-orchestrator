import { execFile } from "node:child_process";
import type { GpuStatus } from "@co/core";

const QUERY = [
  "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu,power.draw,power.limit,clocks.current.sm",
  "--format=csv,noheader,nounits",
];
const FALLBACK_QUERY = ["--query-gpu=name,memory.used,memory.total,utilization.gpu", "--format=csv,noheader,nounits"];
const RETRY_AFTER_FAILURE_MS = 30_000;

function optionalPositive(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "" || raw.includes("N/A")) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export function parseNvidiaSmi(stdout: string): GpuStatus | null {
  const first = stdout.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!first) return null;
  const cols = first.split(",").map((s) => s.trim());
  const [name, used, total, util, temp, power, powerLim, smClock] = cols;
  const usedMb = Number(used);
  const totalMb = Number(total);
  const utilizationPct = Number(util);
  if (!name || !Number.isFinite(usedMb) || !Number.isFinite(totalMb) || totalMb <= 0) return null;
  const temperatureC = optionalPositive(temp);
  const powerWatts = optionalPositive(power);
  const powerLimitWatts = optionalPositive(powerLim);
  const smClockMhz = optionalPositive(smClock);
  return {
    name,
    usedMb,
    totalMb,
    ...(Number.isFinite(utilizationPct) ? { utilizationPct } : {}),
    ...(temperatureC !== undefined ? { temperatureC } : {}),
    ...(powerWatts !== undefined ? { powerWatts } : {}),
    ...(powerLimitWatts !== undefined && powerLimitWatts > 0 ? { powerLimitWatts } : {}),
    ...(smClockMhz !== undefined ? { smClockMhz } : {}),
  };
}

/**
 * Reads real VRAM, thermals, wattage, and SM clocks from nvidia-smi, because Ollama's /api/ps
 * under-reports VRAM by ~15% (research G2/G3; [SC] p.2, 6, 23).
 */
export function createGpuProbe(run: (signal: AbortSignal) => Promise<string> = runNvidiaSmi): (signal: AbortSignal) => Promise<GpuStatus | null> {
  let failedAt = 0;
  return async (signal) => {
    if (failedAt && Date.now() - failedAt < RETRY_AFTER_FAILURE_MS) return null;
    try {
      const status = parseNvidiaSmi(await run(signal));
      failedAt = status ? 0 : Date.now();
      return status;
    } catch {
      failedAt = Date.now();
      return null;
    }
  };
}

function runNvidiaSmi(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("nvidia-smi", QUERY, { timeout: 2_000, windowsHide: true, signal }, (err, stdout) => {
      if (!err) return resolve(stdout);
      execFile("nvidia-smi", FALLBACK_QUERY, { timeout: 2_000, windowsHide: true, signal }, (err2, stdout2) =>
        err2 ? reject(err2) : resolve(stdout2),
      );
    });
  });
}
