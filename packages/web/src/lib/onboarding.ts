import type { CatalogEntry, Download, ProviderStatus } from "@co/core";

/** A catalog row as /api/catalog returns it: the entry plus hardware fit for this PC. */
export interface CatalogRec {
  readonly entry: CatalogEntry;
  readonly fitsGpu: boolean;
  readonly installed: boolean;
  readonly fitLabel: string;
}

/**
 * Where a first-time user is on the way to their first answer:
 * checking → no_engine (install/start one) → no_model (download one) → downloading → ready.
 */
export type SetupStage = "checking" | "no_engine" | "no_model" | "downloading" | "ready";

export function setupStage(engines: readonly ProviderStatus[] | null, chatModelCount: number, downloads: readonly Download[]): SetupStage {
  if (engines === null) return "checking";
  if (chatModelCount > 0) return "ready";
  if (!engines.some((e) => e.reachable)) return "no_engine";
  return downloads.some((d) => d.finishedAt === null) ? "downloading" : "no_model";
}

const CHAT_ROLES: ReadonlySet<CatalogEntry["role"]> = new Set(["generalist", "fast_tool", "moe_speed", "reasoning"]);

/**
 * The one model to suggest to a newcomer: the most capable everyday (generalist) model that fits the graphics
 * card. With an unknown GPU, the smallest chat model, since a model that doesn't fit spills into system RAM and
 * feels broken. Embedding and vision models are never the first pick.
 */
export function recommendModel(items: readonly CatalogRec[], gpuKnown: boolean): CatalogRec | null {
  const chat = items.filter((i) => CHAT_ROLES.has(i.entry.role));
  if (chat.length === 0) return null;
  const smallest = [...chat].sort((a, b) => a.entry.minVramMb - b.entry.minVramMb)[0] ?? null;
  if (!gpuKnown) return smallest;
  const byCapability = (a: CatalogRec, b: CatalogRec) => b.entry.minVramMb - a.entry.minVramMb;
  return (
    chat.filter((i) => i.fitsGpu && i.entry.role === "generalist").sort(byCapability)[0] ??
    chat.filter((i) => i.fitsGpu).sort(byCapability)[0] ??
    smallest
  );
}

/** Above this, the recommended download is long enough to offer something smaller to start with. */
const QUICK_START_OVER_GB = 8;

/**
 * A smaller model to start with while (or instead of) waiting for a big recommendation: the most capable fast model
 * that fits and is at most half the size. Null when the recommendation is already small.
 */
export function quickStartModel(items: readonly CatalogRec[], recommended: CatalogRec | null): CatalogRec | null {
  if (!recommended || recommended.entry.sizeGb <= QUICK_START_OVER_GB) return null;
  return (
    items
      .filter((i) => i.fitsGpu && !i.installed && i.entry.role === "fast_tool" && i.entry.sizeGb <= recommended.entry.sizeGb / 2)
      .sort((a, b) => a.entry.sizeGb - b.entry.sizeGb)[0] ?? null
  );
}

/** The newest download, when it stopped without finishing: the checklist offers to resume it. */
export function stoppedDownload(downloads: readonly Download[]): Download | null {
  const newest = [...downloads].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  return newest && (newest.status === "failed" || newest.status === "cancelled") ? newest : null;
}

/** Catalog order for browsing: the recommendation first, then models that fit, then the rest (stable otherwise). */
export function sortCatalog(items: readonly CatalogRec[], recommendedId: string | null): CatalogRec[] {
  const rank = (i: CatalogRec) => (i.entry.id === recommendedId ? 0 : i.fitsGpu ? 1 : 2);
  return items.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map((x) => x.item);
}

/** A reachable engine that can download models (Ollama today), so one click can fetch the recommendation. */
export function pullTarget(engines: readonly ProviderStatus[] | null): ProviderStatus | null {
  return (engines ?? []).find((e) => e.reachable && e.canPull) ?? null;
}

export const OLLAMA_DOWNLOAD_URL = "https://ollama.com/download";
