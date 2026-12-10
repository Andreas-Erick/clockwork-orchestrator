import { describe, expect, it } from "vitest";
import {
  analyzeThinkingStream,
  classifyCognitiveEffort,
  computeKvCacheMb,
  computeVramBreakdown,
  inferModelDiagnostics,
  pickEmbeddingModel,
  pickFastModel,
  pickMainModel,
  recommendCatalogForGpu,
  sanitizePromptForThinkingModel,
  shouldForceWaitBudget,
} from "../src/index.ts";

describe("cognitive effort router", () => {
  it("routes routine greetings and summaries to instant /no_think and estimates saved overthinking tokens", () => {
    const d = classifyCognitiveEffort("Summarize these three bullet points in plain English.", "auto", true, true);
    expect(d.resolved).toBe("instant");
    expect(d.thinkParam).toBe(false);
    expect(d.thinkingBudgetTokens).toBe(0);
    expect(d.savedTokensEstimate).toBeGreaterThan(100);
  });

  it("routes quantitative prompts to balanced and suggests PAL offload", () => {
    const d = classifyCognitiveEffort("Calculate 17 * 189.40 with a 7.5% discount plus 19% VAT.", "auto", true, true);
    expect(d.resolved).toBe("balanced");
    expect(d.thinkParam).toBe("low");
    expect(d.suggestPal).toBe(true);
    expect(d.thinkingBudgetTokens).toBe(2_048);
  });

  it("routes formal proofs and multi-constraint debugging to deep with capped thinking budget", () => {
    const d = classifyCognitiveEffort(
      "Debug this race condition and prove the lock ordering invariant holds across deadlocks:\n1. Thread A acquires L1\n2. Thread B acquires L2\n3. Both wait on condition variable",
      "auto",
      true,
      true,
    );
    expect(d.resolved).toBe("deep");
    expect(d.thinkParam).toBe("high");
    expect(d.thinkingBudgetTokens).toBe(6_144);
  });

  it("applies concise CoT directive on non-thinking models without setting thinkParam", () => {
    const d = classifyCognitiveEffort("Prove that sqrt(2) is irrational.", "deep", false, false);
    expect(d.thinkParam).toBeUndefined();
    expect(d.applyConciseCot).toBe(true);
  });

  it("strips manual step-by-step CoT boilerplate only when native thinking is active", () => {
    const prompt = "Solve 2x + 5 = 17. Let's think step-by-step.";
    expect(sanitizePromptForThinkingModel(prompt, true)).toEqual({ text: "Solve 2x + 5 = 17.", sanitized: true });
    expect(sanitizePromptForThinkingModel(prompt, false)).toEqual({ text: prompt, sanitized: false });
  });
});

describe("thinking stream oscillation guard & s1 budget forcing", () => {
  it("triggers early exit when candidate answers oscillate >2 times amid hesitation pivots", () => {
    const oscillating =
      "x ".repeat(850) +
      "Therefore, the answer is 42. Wait, let me reconsider the carry. So the answer is 43. " +
      "Actually, hold on, let me check again: answer is 42. No, wait, on second thought answer is 44. Hmm, wait, answer is 42.";
    const verdict = analyzeThinkingStream(oscillating, 6_144);
    expect(verdict.oscillationCount).toBeGreaterThanOrEqual(3);
    expect(verdict.hesitationCount).toBeGreaterThanOrEqual(4);
    expect(verdict.shouldEarlyExit).toBe(true);
    expect(verdict.reason).toMatch(/oscillations/);
  });

  it("triggers early exit on degenerate tail repetition loops", () => {
    const repeatedPhrase = "We must check whether the pointer is null before dereferencing the node. ";
    const verdict = analyzeThinkingStream("Initial setup. " + repeatedPhrase.repeat(6), 6_144);
    expect(verdict.shouldEarlyExit).toBe(true);
    expect(verdict.reason).toMatch(/repetitive/);
  });

  it("triggers s1 Wait budget forcing once when deep thinking stops prematurely (<180 tokens)", () => {
    expect(shouldForceWaitBudget("deep", "Quick glance: looks like 12.", 0)).toBe(true);
    expect(shouldForceWaitBudget("deep", "Quick glance: looks like 12.", 1)).toBe(false);
    expect(shouldForceWaitBudget("instant", "Quick glance.", 0)).toBe(false);
    expect(shouldForceWaitBudget("deep", "Detailed step ".repeat(80), 0)).toBe(false);
  });
});

describe("exact KV cache physics, model diagnostics, and catalog", () => {
  it("halves KV cache footprint under q8_0 and honors hybrid fullAttentionInterval", () => {
    // Qwen3.8-27B style: 64 layers, full attention every 4th layer (16 full layers), 4 KV heads, 256 headDim
    const hybridArch = { layers: 64, fullAttentionInterval: 4, kvHeads: 4, headDim: 256 };
    const f16Mb = computeKvCacheMb(hybridArch, 32_768, 1, "f16");
    const q8Mb = computeKvCacheMb(hybridArch, 32_768, 1, "q8_0");
    expect(f16Mb).toBeGreaterThan(2_100);
    expect(f16Mb).toBeLessThan(2_400);
    expect(q8Mb).toBeLessThan(f16Mb * 0.65);
  });

  it("flags WDDM spillover risk when weights + KV + compute + display exceed physical VRAM", () => {
    const safe = computeVramBreakdown({
      sizeBytes: 17.4e9,
      arch: { layers: 64, fullAttentionInterval: 4, kvHeads: 4, headDim: 256 },
      numCtx: 32_768,
      gpuTotalMb: 24_463,
      gpuUsedMb: 1_400,
      kvPrecision: "q8_0",
    });
    expect(safe.spilloverRisk).toBe(false);

    const overflow = computeVramBreakdown({
      sizeBytes: 22.5e9,
      numCtx: 32_768,
      gpuTotalMb: 24_463,
      gpuUsedMb: 2_200,
      kvPrecision: "f16",
    });
    expect(overflow.spilloverRisk).toBe(true);
  });

  it("warns on sub-4-bit quants and excludes embedding checkpoints from main/fast chat selection", () => {
    const sub4 = inferModelDiagnostics("qwen3:8b-q2_k", 3.1e9, "8B");
    expect(sub4.quantization).toBe("Q2_K");
    expect(sub4.qualityWarnings.join(" ")).toMatch(/Sub-4-bit/);

    const candidates = [
      { provider: "ollama", model: "qwen3-embedding:0.6b", sizeBytes: 600_000_000 },
      { provider: "ollama", model: "qwen3:8b", sizeBytes: 5_200_000_000 },
      { provider: "ollama", model: "qwen3.8:27b", sizeBytes: 17_400_000_000 },
    ];
    expect(pickFastModel(candidates)?.model).toBe("qwen3:8b");
    expect(pickMainModel(candidates, 24_463)?.model).toBe("qwen3.8:27b");
    expect(pickEmbeddingModel(candidates)?.model).toBe("qwen3-embedding:0.6b");

    const catalog = recommendCatalogForGpu(24_463, ["qwen3:8b"]);
    expect(catalog.find((c) => c.entry.id === "qwen3:8b")?.installed).toBe(true);
    expect(catalog.find((c) => c.entry.id === "qwen3.8:27b")?.fitsGpu).toBe(true);
  });
});
