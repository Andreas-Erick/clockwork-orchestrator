import { describe, expect, it } from "vitest";
import { estimateLoadMs, fitsInVram, pickFastModel, pickMainModel } from "../src/index.ts";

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
