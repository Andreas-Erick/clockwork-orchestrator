import { describe, expect, it } from "vitest";
import { computeKvCacheMb, embeddingPrompts, embeddingTag, estimateLoadMs, isChatModel, fitsInVram, pickFastModel, pickMainModel } from "../src/index.ts";

const m = (model: string, sizeBytes?: number) => ({ provider: "ollama", model, sizeBytes });
const RTX_5090_LAPTOP_MB = 24_463;

describe("model sizing", () => {
  it("fits the local 27B (17.7 GB) but not a 22 GB model on a 24 GB card", () => {
    expect(fitsInVram(17_741_872_154, RTX_5090_LAPTOP_MB)).toBe(true);
    expect(fitsInVram(22e9, RTX_5090_LAPTOP_MB)).toBe(false);
  });

  it("picks the largest fitting model as main and the smallest as fast", () => {
    const list = [m("qwen3:8b", 5_225_388_164), m("qwen3.8:27b", 17_741_872_154), m("huge:70b", 42e9)];
    expect(pickMainModel(list, RTX_5090_LAPTOP_MB)?.model).toBe("qwen3.8:27b");
    expect(pickFastModel(list)?.model).toBe("qwen3:8b");
  });

  it("falls back to the first model without GPU or size data, and to the smallest when nothing fits", () => {
    expect(pickMainModel([m("a"), m("b")], RTX_5090_LAPTOP_MB)?.model).toBe("a");
    expect(pickMainModel([m("a", 1e9)], null)?.model).toBe("a");
    expect(pickMainModel([m("big", 60e9), m("bigger", 90e9)], RTX_5090_LAPTOP_MB)?.model).toBe("big");
    expect(pickMainModel([], RTX_5090_LAPTOP_MB)).toBeNull();
  });

  it("estimates load time close to the measured 4.2 s (8B) and 8.7 s (27B)", () => {
    expect(estimateLoadMs(5_225_388_164)).toBeGreaterThan(3_000);
    expect(estimateLoadMs(5_225_388_164)).toBeLessThan(5_000);
    expect(estimateLoadMs(17_741_872_154)).toBeGreaterThan(7_500);
    expect(estimateLoadMs(17_741_872_154)).toBeLessThan(10_000);
  });
});

describe("which models can chat", () => {
  it("leaves out search, sorting, page-reading and decision models, however small", () => {
    const candidates = ["glm-ocr:latest", "tev1:latest", "qwen3-reranker-0.6b", "embeddinggemma-2:270m", "qwen3:8b", "qwen3.8:27b"].map((model, i) => ({ provider: "ollama", model, sizeBytes: (i + 1) * 1e9 }));
    expect(candidates.filter((c) => isChatModel(c.model)).map((c) => c.model)).toEqual(["qwen3:8b", "qwen3.8:27b"]);
    expect(pickFastModel(candidates)?.model).toBe("qwen3:8b");
    expect(isChatModel("anything", ["decision"])).toBe(false);
  });

  it("formats search text the way each embedding family was trained", () => {
    expect(embeddingPrompts("qwen3-embedding:0.6b").query("cats")).toBe("Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:cats");
    expect(embeddingPrompts("embeddinggemma-2:270m").document("text")).toBe("title: none | text: text");
    expect(embeddingPrompts("bge-m3").query("cats")).toBe("cats");
    expect(embeddingTag("bge-m3")).not.toBe(embeddingTag("qwen3-embedding:0.6b"));
  });
});

describe("memory for models with sliding-window attention", () => {
  // Gemma 4 26B-A4B, from its model file: 25 layers see 1,024 tokens, 5 see everything.
  const gemma = { layers: 30, kvHeads: 16, headDim: 512, slidingAttention: { globalWidth: 5 * 2 * 512, windowWidth: 25 * 8 * 256, window: 1_024 } };
  it("grows slowly with the context, as measured (about 0.2 GB from 8K to 32K)", () => {
    const at = (ctx: number) => computeKvCacheMb(gemma, ctx);
    expect(at(32_768) - at(8_192)).toBeGreaterThan(150);
    expect(at(32_768) - at(8_192)).toBeLessThan(300);
    expect(at(512)).toBeLessThan(at(8_192));
  });
});
