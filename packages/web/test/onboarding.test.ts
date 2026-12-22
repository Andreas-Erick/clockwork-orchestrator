import { describe, expect, it } from "vitest";
import { recommendCatalogForGpu, type Download, type ProviderStatus } from "@co/core";
import { pullTarget, quickStartModel, recommendModel, setupStage, sortCatalog, stoppedDownload } from "../src/lib/onboarding.ts";

const engine = (over: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id: "ollama",
  label: "Ollama",
  baseUrl: "http://127.0.0.1:11434",
  reachable: true,
  models: [],
  canPull: true,
  canStart: true,
  warnings: [],
  ...over,
});
const download = (finishedAt: string | null): Download => ({
  id: crypto.randomUUID(),
  provider: "ollama",
  model: "qwen3:8b",
  status: finishedAt ? "done" : "downloading",
  completedBytes: 1,
  totalBytes: 2,
  bytesPerSec: 1,
  warnings: [],
  error: null,
  startedAt: "2026-12-10T10:00:00Z",
  finishedAt,
});

describe("first-run setup stage", () => {
  it.each([
    ["checking", null, 0, []],
    ["no_engine", [engine({ reachable: false })], 0, []],
    ["no_model", [engine()], 0, []],
    ["no_model", [engine()], 0, [download("2026-12-10T10:05:00Z")]], // a finished download isn't progress
    ["downloading", [engine()], 0, [download(null)]],
    ["ready", [engine()], 1, []],
  ] as const)("%s", (expected, engines, models, downloads) => {
    expect(setupStage(engines, models, downloads)).toBe(expected);
  });
});

describe("the one recommended model", () => {
  const ids = (totalMb: number | null) => recommendModel(recommendCatalogForGpu(totalMb, []), totalMb !== null)?.entry.id;

  it("is the most capable everyday model that fits the graphics card", () => {
    expect(ids(24_463)).toBe("qwen3.8:27b"); // 24 GB laptop GPU
    expect(ids(16_384)).toBe("qwen3:14b");
  });

  it("is the smallest chat model when the GPU is unknown or too small for any generalist", () => {
    const smallestChat = recommendCatalogForGpu(null, [])
      .filter((i) => !["embedding", "reranker", "ocr", "vision"].includes(i.entry.role))
      .sort((a, b) => a.entry.minVramMb - b.entry.minVramMb)[0]!.entry.id;
    expect(ids(null)).toBe(smallestChat);
    expect(ids(2_048)).toBe(smallestChat);
  });

  it("is never a search, sorting, page-reading or vision model", () => {
    for (const mb of [null, 4_096, 8_192, 12_288, 24_463, 49_152]) {
      const pick = recommendModel(recommendCatalogForGpu(mb, []), mb !== null);
      expect(["embedding", "reranker", "ocr", "vision"]).not.toContain(pick?.entry.role);
    }
  });

  it("lists the recommendation first, then what fits, otherwise keeping catalog order", () => {
    const items = recommendCatalogForGpu(16_384, []);
    const sorted = sortCatalog(items, "qwen3:14b");
    expect(sorted[0]?.entry.id).toBe("qwen3:14b");
    const firstMisfit = sorted.findIndex((i) => !i.fitsGpu);
    expect(sorted.slice(firstMisfit).every((i) => !i.fitsGpu)).toBe(true);
    expect(sorted).toHaveLength(items.length);
  });
});

describe("starting sooner with a smaller model", () => {
  const quick = (totalMb: number | null) => {
    const items = recommendCatalogForGpu(totalMb, []);
    return quickStartModel(items, recommendModel(items, totalMb !== null));
  };

  it("offers a fitting model of at most half the size when the recommendation is a long download", () => {
    const pick = quick(24_463);
    expect(pick?.entry.role).toBe("fast_tool");
    expect(pick?.fitsGpu).toBe(true);
    expect(pick!.entry.sizeGb).toBeLessThanOrEqual(17.4 / 2);
  });

  it("offers nothing when the recommendation is already small, or there is none", () => {
    expect(quick(8_192)).toBeNull();
    expect(quickStartModel([], null)).toBeNull();
  });
});

describe("a download that stopped", () => {
  const stopped = (status: Download["status"], startedAt: string): Download => ({ ...download("2026-12-10T10:05:00Z"), status, startedAt });

  it("is offered again after it failed or was cancelled", () => {
    expect(stoppedDownload([stopped("failed", "2026-12-10T10:00:00Z")])?.status).toBe("failed");
    expect(stoppedDownload([stopped("cancelled", "2026-12-10T10:00:00Z")])?.status).toBe("cancelled");
  });

  it("is forgotten once a newer download runs or finishes, whatever the list order", () => {
    const old = stopped("failed", "2026-12-10T10:00:00Z");
    expect(stoppedDownload([stopped("done", "2026-12-10T11:00:00Z"), old])).toBeNull();
    expect(stoppedDownload([old, stopped("downloading", "2026-12-10T11:00:00Z")])).toBeNull();
    expect(stoppedDownload([])).toBeNull();
  });
});

describe("one-click download target", () => {
  it("is a reachable engine that can download models", () => {
    expect(pullTarget([engine({ id: "lmstudio", canPull: false }), engine()])?.id).toBe("ollama");
    expect(pullTarget([engine({ reachable: false })])).toBeNull();
    expect(pullTarget(null)).toBeNull();
  });
});
