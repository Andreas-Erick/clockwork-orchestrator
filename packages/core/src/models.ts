import type { ModelArchitecture, VramBreakdown } from "./schemas.ts";

/**
 * Model sizing, exact KV-cache physics, and diagnostic rules taken from the research PDFs:
 * - footprint = weights + KV cache + compute buffers + display/OS ([SC] p.13–16); /api/ps under-reports by ~15% [LOCAL].
 * - keep ~1.5 GB for the display and OS when the monitor runs on the same GPU ([SC] p.15).
 * - prefer the largest model that fits at 4–8 bits ([MI] p.3, p.5); avoid <4 bits on reasoning/coding ([MI] p.7).
 */
export const OS_HEADROOM_MB = 1_536;
const FOOTPRINT_FACTOR = 1.25;
export const PS_UNDER_REPORT_FACTOR = 1.15;
const MB = 1024 * 1024;
const SLIDING_BATCH_TOKENS = 512;

export function estimateFootprintMb(sizeBytes: number | undefined): number {
  return Math.round(((sizeBytes ?? 8e9) * FOOTPRINT_FACTOR) / MB);
}

export function fitsInVram(sizeBytes: number | undefined, totalMb: number): boolean {
  return estimateFootprintMb(sizeBytes) + OS_HEADROOM_MB <= totalMb;
}

export interface ModelCandidate {
  readonly provider: string;
  readonly model: string;
  readonly sizeBytes?: number | undefined;
  readonly remote?: boolean | undefined;
}

/** Ollama's names for models that run on its servers: "gemma4:cloud", "gpt-oss:120b-cloud". */
export function isCloudModelName(modelId: string): boolean {
  return /[:-]cloud$/i.test(modelId);
}

export const remoteModelMessage = (model: string): string =>
  `${model} runs on Ollama's servers, not on this computer, so Clockwork only uses it for plain chat: no files, folders, email or tasks. Pick a model that is installed here.`;

/** Models an automatic choice may use. One that runs on someone else's servers is only ever the user's own pick. */
const localOnly = <T extends ModelCandidate>(candidates: readonly T[]): T[] => candidates.filter((c) => !c.remote && !isCloudModelName(c.model));

export function isEmbeddingModelName(modelId: string): boolean {
  return /(?:^|[/:_-])(embed|embedding|bge-m3|bge-large|bge-small|nomic-embed|mxbai-embed|snowflake-arctic-embed|harrier)/i.test(modelId);
}

export function isRerankerModelName(modelId: string): boolean {
  return /(?:^|[/:_-])(rerank|reranker)/i.test(modelId);
}

/** Small models made to read page images (GLM-OCR and the like): they transcribe, they don't chat. */
export function isOcrModelName(modelId: string): boolean {
  return /(?:^|[/:_-])[a-z0-9.]*ocr/i.test(modelId);
}

/** Models that only score fixed answers (Ollama's decision models): they can't write a reply. */
function isDecisionModel(modelId: string, capabilities?: readonly string[]): boolean {
  return capabilities?.includes("decision") === true || /(?:^|\/)(?:tev\d|nimble)/i.test(modelId);
}

/** Whether a model can hold a conversation. Search, sorting, page-reading and decision models can't. */
export function isChatModel(modelId: string, capabilities?: readonly string[]): boolean {
  return !isEmbeddingModelName(modelId) && !isRerankerModelName(modelId) && !isOcrModelName(modelId) && !isDecisionModel(modelId, capabilities);
}

/** The default "main" model: the largest generative one that fits in GPU memory; without size data, the first one. */
export function pickMainModel<T extends ModelCandidate>(candidates: readonly T[], totalMb: number | null): T | null {
  const local = localOnly(candidates);
  const generative = local.filter((c) => isChatModel(c.model));
  const pool = generative.length > 0 ? generative : local;
  const sized = pool.filter((c) => c.sizeBytes !== undefined);
  if (totalMb === null || sized.length === 0) return pool[0] ?? null;
  const fitting = sized.filter((c) => fitsInVram(c.sizeBytes, totalMb)).sort((a, b) => (b.sizeBytes ?? 0) - (a.sizeBytes ?? 0));
  return fitting[0] ?? [...sized].sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0))[0] ?? null;
}

/** The "fast" model: the smallest generative one, for quick questions and routing ([MS] p.1–3 tiers). */
export function pickFastModel<T extends ModelCandidate>(candidates: readonly T[]): T | null {
  const local = localOnly(candidates);
  const generative = local.filter((c) => isChatModel(c.model));
  const pool = generative.length > 0 ? generative : local;
  const sized = pool.filter((c) => c.sizeBytes !== undefined).sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0));
  return sized[0] ?? null;
}

/** Pick an installed embedding checkpoint if one exists (prefers tiny CPU/co-resident friendly ones first). */
export function pickEmbeddingModel<T extends ModelCandidate>(candidates: readonly T[]): T | null {
  const embedders = localOnly(candidates).filter((c) => isEmbeddingModelName(c.model));
  if (embedders.length === 0) return null;
  return [...embedders].sort((a, b) => (a.sizeBytes ?? 5e8) - (b.sizeBytes ?? 5e8))[0] ?? null;
}

/**
 * How each embedding family wants queries and documents written (model cards: Qwen3-Embedding, EmbeddingGemma 1/2,
 * nomic-embed-text, mxbai-embed-large). Leaving the query instruction out costs a few percent of retrieval quality.
 * `format` is stored with every index: a different model or format makes the stored vectors useless.
 */
export interface EmbeddingPrompts {
  readonly format: string;
  query(text: string): string;
  document(text: string, title?: string): string;
}

const asIs = (text: string) => text;
const EMBEDDING_PROMPTS: readonly (EmbeddingPrompts & { readonly match: RegExp })[] = [
  {
    match: /qwen3-embedding/i,
    format: "qwen3-1",
    query: (q) => `Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:${q}`,
    document: asIs,
  },
  { match: /embeddinggemma/i, format: "gemma-1", query: (q) => `task: search result | query: ${q}`, document: (t, title) => `title: ${title ?? "none"} | text: ${t}` },
  { match: /nomic-embed-text/i, format: "nomic-1", query: (q) => `search_query: ${q}`, document: (t) => `search_document: ${t}` },
  { match: /mxbai-embed-large/i, format: "mxbai-1", query: (q) => `Represent this sentence for searching relevant passages: ${q}`, document: asIs },
];

export function embeddingPrompts(modelId: string): EmbeddingPrompts {
  return EMBEDDING_PROMPTS.find((p) => p.match.test(modelId)) ?? { format: "plain-1", query: asIs, document: asIs };
}

/** Identifies the vectors an index holds: the model and the text format they were made with. */
export const embeddingTag = (modelId: string): string => `${modelId}@${embeddingPrompts(modelId).format}`;

/** Bytes per KV element ([SC] p.14): FP16 = 2, FP8 = 1, GGUF q8_0 = 34/32 = 1.0625. */
export function kvBytesPerElement(precision: "f16" | "q8_0" | "fp8"): number {
  if (precision === "f16") return 2;
  if (precision === "fp8") return 1;
  return 1.0625;
}

/**
 * Exact KV cache formula ([SC] p.14): 2 * L_full * H_kv * D_h * C * S * B_elem.
 * Accounts for hybrid attention models (e.g. fullAttentionInterval = 4 -> 1/4 full layers + ~192 MB recurrent state).
 */
export function computeKvCacheMb(
  arch: ModelArchitecture | undefined,
  numCtx: number,
  slots = 1,
  precision: "f16" | "q8_0" | "fp8" = "q8_0",
  fallbackWeightBytes?: number,
): number {
  const bElem = kvBytesPerElement(precision);
  if (arch?.slidingAttention) {
    const { globalWidth, windowWidth, window } = arch.slidingAttention;
    // The engine keeps one processing batch beyond the window.
    const windowTokens = Math.min(numCtx, window + SLIDING_BATCH_TOKENS);
    return Math.round((2 * (globalWidth * numCtx + windowWidth * windowTokens) * Math.max(1, slots) * bElem) / MB);
  }
  if (arch?.layers && arch.kvHeads && arch.headDim) {
    const interval = arch.fullAttentionInterval && arch.fullAttentionInterval > 1 ? arch.fullAttentionInterval : 1;
    const fullLayers = Math.ceil(arch.layers / interval);
    const kvBytes = 2 * fullLayers * arch.kvHeads * arch.headDim * numCtx * Math.max(1, slots) * bElem;
    const recurrentOverheadMb = interval > 1 ? 192 : 0;
    return Math.round(kvBytes / MB + recurrentOverheadMb);
  }
  // Architectural fallback calibrated to GQA-8 norms (~144 KiB/tok at f16 for 8B, ~256 KiB/tok at f16 for 32B).
  const isLarge = (fallbackWeightBytes ?? 8e9) > 12e9;
  const f16KibPerTok = isLarge ? 192 : 144;
  const bytes = f16KibPerTok * 1024 * (bElem / 2) * numCtx * Math.max(1, slots);
  return Math.round(bytes / MB);
}

/** Four-part memory budget ([SC] p.13–15): Weights + KV + Compute + Display/OS. */
export function computeVramBreakdown(input: {
  readonly sizeBytes?: number | undefined;
  readonly arch?: ModelArchitecture | undefined;
  readonly numCtx: number;
  readonly gpuTotalMb: number;
  readonly gpuUsedMb: number;
  readonly residentVramBytes?: number | undefined;
  readonly kvPrecision?: "f16" | "q8_0" | "fp8" | undefined;
}): VramBreakdown {
  const kvPrecision = input.kvPrecision ?? "q8_0";
  const weightsMb = Math.round((input.sizeBytes ?? 8e9) / MB);
  const kvCacheMb = computeKvCacheMb(input.arch, input.numCtx, 1, kvPrecision, input.sizeBytes);
  const computeMb = weightsMb > 12_000 ? 1_024 : 640;
  // Estimate display/OS reservation from non-model GPU usage, clamped to realistic bounds ([SC] p.14: 0.35–4.0 GiB).
  const residentMb = input.residentVramBytes ? Math.round((input.residentVramBytes * PS_UNDER_REPORT_FACTOR) / MB) : 0;
  const nonModelUsed = Math.max(350, input.gpuUsedMb - residentMb);
  const displayOsMb = Math.min(4_096, Math.max(512, Math.round(nonModelUsed)));
  const requiredTotal = weightsMb + kvCacheMb + computeMb + displayOsMb;
  const freeMb = Math.max(0, Math.round(input.gpuTotalMb - requiredTotal));
  const spilloverRisk = requiredTotal > input.gpuTotalMb - 256;
  return { weightsMb, kvCacheMb, computeMb, displayOsMb, freeMb, spilloverRisk, kvPrecision };
}

export interface ModelDiagnostics {
  readonly quantization?: string;
  readonly bitsPerWeight?: number;
  readonly rulerEffectiveCtx: number;
  readonly qualityWarnings: string[];
  readonly isEmbeddingOnly: boolean;
}

const QUANT_BPW: Record<string, number> = {
  IQ1_S: 1.56,
  IQ1_M: 1.75,
  IQ2_XXS: 2.06,
  IQ2_XS: 2.31,
  Q2_K: 2.63,
  Q2_K_S: 2.5,
  IQ3_XXS: 3.06,
  IQ3_XS: 3.3,
  Q3_K_S: 3.44,
  Q3_K_M: 3.91,
  Q3_K_L: 4.27,
  IQ4_XS: 4.25,
  Q4_0: 4.5,
  Q4_K_S: 4.58,
  Q4_K_M: 4.89,
  MXFP4: 4.25,
  NVFP4: 4.25,
  Q5_0: 5.5,
  Q5_K_S: 5.54,
  Q5_K_M: 5.7,
  Q6_K: 6.56,
  Q8_0: 8.5,
  FP8: 8.0,
  F16: 16.0,
  BF16: 16.0,
};

export function parseParameterBillions(modelId: string, parameterSize?: string): number | null {
  const source = `${parameterSize ?? ""} ${modelId}`;
  const m = /(\d+(?:\.\d+)?)\s*[bB]\b/.exec(source);
  if (!m?.[1]) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

export function detectQuantTag(modelId: string, explicitQuant?: string): string | undefined {
  const src = `${explicitQuant ?? ""} ${modelId}`.toUpperCase();
  for (const tag of Object.keys(QUANT_BPW)) {
    if (new RegExp(`(?:^|[:_\\-\\s])${tag}(?:$|[:_\\-\\s])`).test(src)) return tag;
  }
  return explicitQuant || undefined;
}

/**
 * Inspects a model's name, size, and architecture to surface scientific guardrails ([MI] p.2, 7; [MS] p.17, 21).
 */
export function inferModelDiagnostics(
  modelId: string,
  sizeBytes?: number,
  parameterSize?: string,
  arch?: ModelArchitecture,
): ModelDiagnostics {
  const isEmbeddingOnly = isEmbeddingModelName(modelId);
  const quant = detectQuantTag(modelId, arch?.quantization);
  const paramsB = parseParameterBillions(modelId, parameterSize);
  let bpw = arch?.bitsPerWeight ?? (quant ? QUANT_BPW[quant] : undefined);
  if (!bpw && sizeBytes && paramsB && paramsB >= 0.5) {
    const est = (sizeBytes * 8) / (paramsB * 1e9);
    if (est >= 1.2 && est <= 18) bpw = Number(est.toFixed(2));
  }

  // RULER effective context ceiling ([MI] p.2, 12; [MS] p.10): advertised windows exceed reasoning fidelity.
  let rulerEffectiveCtx = 16_384;
  if (paramsB !== null) {
    if (paramsB < 4) rulerEffectiveCtx = 8_192;
    else if (paramsB <= 10) rulerEffectiveCtx = 16_384;
    else rulerEffectiveCtx = 32_768;
  } else if ((sizeBytes ?? 0) > 12e9) {
    rulerEffectiveCtx = 32_768;
  }

  const qualityWarnings: string[] = [];
  if (bpw !== undefined && bpw < 3.8 && !isEmbeddingOnly) {
    qualityWarnings.push(
      `Sub-4-bit quantization (~${bpw.toFixed(1)} bpw) degrades reasoning 5–25%+ and triggers repetition loops or unclosed <think> blocks. Prefer Q4_K_M or Q5_K_M.`,
    );
  }
  if (/gemma[-_:]?4/i.test(modelId)) {
    qualityWarnings.push("Strong at math, algorithms and visual reasoning, but avoid assigning multi-file repository bug-fixing loops.");
    qualityWarnings.push("Often guesses instead of saying it doesn't know. Give it the source when facts matter.");
  }
  if (/muse[-_:]?glimmer/i.test(modelId)) {
    qualityWarnings.push("High MCP tool-calling accuracy, but high open-domain hallucination rate—pair with Workspace RAG grounding.");
  }

  return {
    ...(quant ? { quantization: quant } : {}),
    ...(bpw !== undefined ? { bitsPerWeight: bpw } : {}),
    rulerEffectiveCtx,
    qualityWarnings,
    isEmbeddingOnly,
  };
}
