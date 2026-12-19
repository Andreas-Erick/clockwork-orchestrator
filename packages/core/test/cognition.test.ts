import { describe, expect, it } from "vitest";
import {
  analyzeThinkingStream,
  classifyCognitiveEffort,
  computeKvCacheMb,
  computeVramBreakdown,
  inferModelDiagnostics,
  OS_HEADROOM_MB,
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
    expect(d.savedTokensEstimate).toBe(420);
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

  it("sends only a thinking level the model has, because engines swap an unknown one for the default without saying so", () => {
    const qwen38 = [false, "low", "medium", "xhigh"];
    const level = (effort: "balanced" | "deep", levels: boolean | (boolean | string)[]) => classifyCognitiveEffort("x", effort, true, levels).thinkParam;
    expect([level("balanced", qwen38), level("deep", qwen38)]).toEqual(["low", "medium"]);
    expect([level("balanced", ["low", "medium", "high"]), level("deep", ["low", "medium", "high"])]).toEqual(["low", "high"]);
    expect([level("balanced", [false, true]), level("deep", [false, true])]).toEqual([true, true]); // on/off only
    expect([level("balanced", false), level("deep", true)]).toEqual([true, "high"]);
  });

  it("thinks before answering a question about a given text, but not for summaries, writing or without a text", () => {
    const auto = (message: string, hasSource: boolean) => classifyCognitiveEffort(message, "auto", true, true, hasSource).resolved;
    for (const q of ["How many patients finished the trial?", "And what were the limitations?", "Compare the two offers", "What is the deadline?"]) {
      expect(auto(q, true), q).toBe("balanced");
      expect(auto(q, false), q).toBe("instant");
    }
    for (const q of ["Summarise this paper in 5 bullet points", "Can you draft a reply to this?", "Translate this", "Thanks!"]) expect(auto(q, true), q).toBe("instant");
    expect(classifyCognitiveEffort("How many finished?", "instant", true, true, true).resolved).toBe("instant"); // the user's choice wins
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

  it("counts a model as fitting only within the VRAM left after the OS reservation", () => {
    const fits = (totalMb: number | null, id: string) => recommendCatalogForGpu(totalMb, []).find((c) => c.entry.id === id)?.fitsGpu;
    const big = recommendCatalogForGpu(null, []).reduce((a, b) => (b.entry.minVramMb > a.entry.minVramMb ? b : a)).entry;
    expect(fits(big.minVramMb + OS_HEADROOM_MB, big.id)).toBe(true);
    expect(fits(big.minVramMb + OS_HEADROOM_MB - 1, big.id)).toBe(false); // raw total would "fit", the OS still needs its share
    expect(fits(null, big.id)).toBe(true); // unknown GPU: don't hide anything
  });
});

describe("effort routing boundaries", () => {
  it.each([
    ["Architect a plugin system for the editor.", "balanced"], // one strong signal: not enough for deep
    ["Prove that this function terminates.", "balanced"],
    ["Architect and prove a lock-free queue design.", "deep"], // two strong signals cross the deep threshold
    ["Summarize the trade-offs between REST and gRPC.", "instant"], // a routine ask stays cheap despite a weak signal
  ] as const)("%s -> %s", (prompt, expected) => {
    expect(classifyCognitiveEffort(prompt, "auto", true, true).resolved).toBe(expected);
  });
});

describe("thinking budget and oscillation thresholds", () => {
  // Distinct tokens so the repetition-loop detector can't fire first; 3.5 chars per estimated token.
  const thinkingOf = (chars: number) => Array.from({ length: chars }, (_, i) => `s${i} `).join("").slice(0, chars);

  it("stops exactly at the thinking budget, and never when the budget is zero (instant mode)", () => {
    expect(analyzeThinkingStream(thinkingOf(7_168), 2_048)).toMatchObject({
      estimatedThinkingTokens: 2_048,
      shouldEarlyExit: true,
      reason: expect.stringMatching(/2,048-token adaptive thinking cap/),
    });
    expect(analyzeThinkingStream(thinkingOf(7_164), 2_048)).toMatchObject({ estimatedThinkingTokens: 2_047, shouldEarlyExit: false });
    expect(analyzeThinkingStream(thinkingOf(7_168), 0).shouldEarlyExit).toBe(false);
  });

  const flips3 = "So the answer is 42. Wait, the answer is 43. Actually, the answer is 42. Hold on, let me reconsider: the answer is 44.";
  const flips2 = "So the answer is 42. Wait, the answer is 43. Actually, hold on, let me reconsider: the answer is 42.";
  const atTokens = (tokens: number, tail: string) => `${"x".repeat(Math.floor(tokens * 3.5) - tail.length - 1)} ${tail}`;

  it("exits on 3 oscillations with 4 hesitations from 450 tokens, not before", () => {
    expect(analyzeThinkingStream(atTokens(450, flips3), 6_144)).toMatchObject({ oscillationCount: 3, hesitationCount: 4, estimatedThinkingTokens: 450, shouldEarlyExit: true });
    expect(analyzeThinkingStream(atTokens(449, flips3), 6_144)).toMatchObject({ estimatedThinkingTokens: 449, shouldEarlyExit: false });
  });

  it("tolerates two oscillations however much it hesitates", () => {
    expect(analyzeThinkingStream(atTokens(520, flips2), 6_144)).toMatchObject({ oscillationCount: 2, hesitationCount: 4, shouldEarlyExit: false });
  });
});
