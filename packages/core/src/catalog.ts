import { z } from "zod";
import { OS_HEADROOM_MB } from "./models.ts";

/**
 * Curated 2026 Local AI Model Catalog ([MS] p.21–25; [MI] p.3–7).
 * Replaces blind tag-guessing with hardware-fitted, license-audited recommendations.
 */
export const ModelRole = z.enum(["generalist", "moe_speed", "fast_tool", "coding", "reasoning", "embedding", "vision"]);
export type ModelRole = z.infer<typeof ModelRole>;

export const CatalogEntry = z.strictObject({
  id: z.string(),
  title: z.string(),
  role: ModelRole,
  roleLabel: z.string(),
  sizeGb: z.number().positive(),
  minVramMb: z.number().int().positive(),
  quantization: z.string(),
  license: z.enum(["Apache-2.0", "MIT"]),
  rulerSafeCtx: z.number().int().positive(),
  summary: z.string(),
  caution: z.string().optional(),
});
export type CatalogEntry = z.infer<typeof CatalogEntry>;

export const CURATED_CATALOG: readonly CatalogEntry[] = [
  {
    id: "qwen3.8:27b",
    title: "Qwen 3.8 27B",
    role: "generalist",
    roleLabel: "24 GB Flagship Generalist",
    sizeGb: 17.4,
    minVramMb: 21_500,
    quantization: "Q4_K_M (Hybrid Attention)",
    license: "Apache-2.0",
    rulerSafeCtx: 32_768,
    summary: "Top dense 24 GB workstation generalist for coding, multimodal, extraction and planning (89.2% GPQA, 90.3% LiveCodeBench v6).",
  },
  {
    id: "qwen3:30b-a3b",
    title: "Qwen 3 30B-A3B (Sparse MoE)",
    role: "moe_speed",
    roleLabel: "Ultra-Fast MoE (3.3B Active)",
    sizeGb: 18.5,
    minVramMb: 22_000,
    quantization: "Q4_K_M",
    license: "Apache-2.0",
    rulerSafeCtx: 32_768,
    summary: "30B parameter knowledge while activating only 3.3B parameters per token for 3–5x faster decode throughput and instant /no_think switching.",
  },
  {
    id: "qwen3:14b",
    title: "Qwen 3 14B",
    role: "generalist",
    roleLabel: "12–16 GB Balanced Generalist",
    sizeGb: 9.3,
    minVramMb: 12_000,
    quantization: "Q4_K_M",
    license: "Apache-2.0",
    rulerSafeCtx: 32_768,
    summary: "Strong reasoning and tool-calling dense checkpoint that fits comfortably on 12–16 GB GPUs with generous KV headroom.",
  },
  {
    id: "qwen3.5:9b",
    title: "Qwen 3.5 9B",
    role: "fast_tool",
    roleLabel: "Fast Tool & Worker SLM",
    sizeGb: 6.6,
    minVramMb: 8_500,
    quantization: "Q5_K_M",
    license: "Apache-2.0",
    rulerSafeCtx: 16_384,
    summary: "Low-latency SLM tuned for bounded agent steps, structured extraction, and tool invocation without overthinking overhead.",
  },
  {
    id: "qwen3:8b",
    title: "Qwen 3 8B",
    role: "fast_tool",
    roleLabel: "Compact 8 GB Fast Mode",
    sizeGb: 5.2,
    minVramMb: 7_500,
    quantization: "Q4_K_M",
    license: "Apache-2.0",
    rulerSafeCtx: 16_384,
    summary: "Fast everyday chat, summarization, and hybrid thinking switch (/think + /no_think) on 8 GB+ GPUs.",
  },
  {
    id: "gemma4:12b",
    title: "Gemma 4 12B Unified",
    role: "reasoning",
    roleLabel: "STEM & Math Specialist",
    sizeGb: 7.8,
    minVramMb: 10_500,
    quantization: "Q4_K_M",
    license: "Apache-2.0",
    rulerSafeCtx: 16_384,
    summary: "High math and scientific reasoning efficiency on 12–16 GB laptops (78.8% GPQA, 77.5% AIME).",
    caution: "Use for math, science and visual QA; prefer Qwen models for multi-file SWE bug-fixing loops.",
  },
  {
    id: "qwen3-embedding:0.6b",
    title: "Qwen 3 Embedding 0.6B",
    role: "embedding",
    roleLabel: "Hybrid RAG Embedder (Tiny)",
    sizeGb: 0.6,
    minVramMb: 1_200,
    quantization: "FP16 / Q8_0",
    license: "Apache-2.0",
    rulerSafeCtx: 32_768,
    summary: "Unlocks Gear-2 Hybrid BM25 + Vector RAG across 100+ languages in ~600 MB without heavy VRAM overhead.",
  },
  {
    id: "bge-m3",
    title: "BGE-M3 Embedder",
    role: "embedding",
    roleLabel: "Hybrid Lexical+Dense Embedder",
    sizeGb: 1.2,
    minVramMb: 1_800,
    quantization: "FP16",
    license: "MIT",
    rulerSafeCtx: 8_192,
    summary: "MIT-licensed 568M multilingual embedding checkpoint for high-precision technical and financial Workspace RAG.",
  },
  {
    id: "qwen3-vl:8b",
    title: "Qwen 3 VL 8B",
    role: "vision",
    roleLabel: "Charts & UI Vision",
    sizeGb: 6.1,
    minVramMb: 8_500,
    quantization: "Q4_K_M",
    license: "Apache-2.0",
    rulerSafeCtx: 16_384,
    summary: "Compact vision-language specialist for diagrams, charts, and screenshot inspection.",
  },
];

export interface RecommendedCatalogItem {
  readonly entry: CatalogEntry;
  readonly fitsGpu: boolean;
  readonly installed: boolean;
  readonly fitLabel: string;
}

export function recommendCatalogForGpu(totalMb: number | null, installedIds: readonly string[]): RecommendedCatalogItem[] {
  const installedLower = new Set(installedIds.map((id) => id.toLowerCase()));
  return CURATED_CATALOG.map((entry) => {
    const installed =
      installedLower.has(entry.id.toLowerCase()) ||
      installedLower.has(`${entry.id.toLowerCase()}:latest`);
    const usableMb = totalMb !== null ? Math.max(0, totalMb - OS_HEADROOM_MB) : null;
    // Compare against what's left after the OS/compositor reservation, not the raw total.
    const fitsGpu = usableMb === null ? true : entry.minVramMb <= usableMb;
    const fitLabel =
      totalMb === null
        ? `~${entry.sizeGb.toFixed(1)} GB`
        : fitsGpu
          ? `Fits ${(totalMb / 1024).toFixed(0)} GB GPU (~${entry.sizeGb.toFixed(1)} GB)`
          : `Needs ${(entry.minVramMb / 1024).toFixed(0)} GB VRAM (will spill to RAM)`;
    return { entry, fitsGpu, installed, fitLabel };
  });
}
