import { z } from "zod";

export const IntelTaskCategory = z.enum([
  "overall",
  "coding",
  "reasoning",
  "tool_use",
  "rag_long_ctx",
  "fast_slm",
  "vision",
  "embeddings",
]);
export type IntelTaskCategory = z.infer<typeof IntelTaskCategory>;

export const INTEL_TASK_LABELS: Record<IntelTaskCategory, { label: string; subtitle: string; benchmarks: string }> = {
  overall: {
    label: "Best overall",
    subtitle: "All-round models for everyday questions, writing and coding",
    benchmarks: "LiveBench · Arena Open-Weight · MMLU-Pro",
  },
  coding: {
    label: "Coding",
    subtitle: "Writing, fixing and changing code",
    benchmarks: "Aider Polyglot · SWE-bench Verified · LiveCodeBench",
  },
  reasoning: {
    label: "Math and logic",
    subtitle: "Math, science and step-by-step problems",
    benchmarks: "AIME · GPQA-Diamond · MATH-500",
  },
  tool_use: {
    label: "Doing tasks",
    subtitle: "Following a plan and using tools such as files, email and search",
    benchmarks: "Berkeley Function-Calling (BFCL) · Tau-Bench",
  },
  rag_long_ctx: {
    label: "Long documents",
    subtitle: "Answering from long texts and from files found in your folder",
    benchmarks: "RULER Effective Context · FRAMES · Needle-in-Haystack",
  },
  fast_slm: {
    label: "Small and fast",
    subtitle: "Quick replies on 8–12 GB graphics cards",
    benchmarks: "LiveBench <10B · BFCL Small · Tok/s Efficiency",
  },
  vision: {
    label: "Images and scans",
    subtitle: "Reading screenshots, charts and scanned pages",
    benchmarks: "MMMU · DocVQA · ChartQA",
  },
  embeddings: {
    label: "Folder search",
    subtitle: "Helpers that find passages by meaning. Not for chatting",
    benchmarks: "MTEB Multilingual & Code Retrieval",
  },
};

export const IntelSourceTier = z.enum([
  "official_release",
  "verified_benchmark",
  "lab_registry",
  "research_primary",
]);
export type IntelSourceTier = z.infer<typeof IntelSourceTier>;

export const IntelSourceBadge = z.strictObject({
  id: z.string(),
  label: z.string(),
  url: z.string(),
  tier: IntelSourceTier,
  status: z.enum(["ok", "error"]),
  itemCount: z.number().int().nonnegative(),
  error: z.string().optional(),
});
export type IntelSourceBadge = z.infer<typeof IntelSourceBadge>;

export const IntelNewsCategory = z.enum(["engine", "model_release", "benchmark", "research"]);
export type IntelNewsCategory = z.infer<typeof IntelNewsCategory>;

export const IntelNewsItem = z.strictObject({
  id: z.string(),
  title: z.string(),
  url: z.string(),
  sourceName: z.string(),
  sourceTier: IntelSourceTier,
  category: IntelNewsCategory,
  publishedAt: z.string(),
  summary: z.string(),
  matchedTasks: z.array(IntelTaskCategory),
  metrics: z.string().optional(),
});
export type IntelNewsItem = z.infer<typeof IntelNewsItem>;

export const LeaderboardEntry = z.strictObject({
  model: z.string(),
  creator: z.string(),
  benchmark: z.string(),
  score: z.string(),
  secondaryMetric: z.string().optional(),
  date: z.string().optional(),
  url: z.string(),
  openWeight: z.boolean(),
});
export type LeaderboardEntry = z.infer<typeof LeaderboardEntry>;

export const TaskModelRecommendation = z.strictObject({
  id: z.string(),
  rank: z.number().int().positive(),
  modelName: z.string(),
  creator: z.string(),
  ollamaTag: z.string().nullable(),
  url: z.string(),
  task: IntelTaskCategory,
  tier: z.enum(["fits_your_gpu", "live_challenger", "heavy_reference"]),
  vramRequiredGb: z.number().nonnegative().nullable(),
  fitsDetectedGpu: z.boolean(),
  benchmarkSummary: z.string(),
  whyBestForTask: z.string(),
  license: z.string(),
  updatedAt: z.string(),
  isLiveDiscovered: z.boolean(),
});
export type TaskModelRecommendation = z.infer<typeof TaskModelRecommendation>;

export const IntelRadarReport = z.strictObject({
  scannedAt: z.string(),
  task: IntelTaskCategory,
  customQuery: z.string().nullable(),
  detectedVramGb: z.number().positive().nullable(),
  sources: z.array(IntelSourceBadge),
  recommendations: z.array(TaskModelRecommendation),
  leaderboard: z.array(LeaderboardEntry),
  developments: z.array(IntelNewsItem),
});
export type IntelRadarReport = z.infer<typeof IntelRadarReport>;

export const ScanIntelBody = z.strictObject({
  task: IntelTaskCategory.default("overall"),
  customQuery: z.string().trim().max(120).optional(),
  vramGb: z.number().positive().max(1024).optional(),
});
export type ScanIntelBody = z.infer<typeof ScanIntelBody>;
