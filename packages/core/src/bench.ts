import { z } from "zod";
import { ProviderId } from "./schemas.ts";

/**
 * Contracts for the built-in A/B "Ordinary Raw Wrapper vs. Clockwork Compound Engine"
 * Local Intelligence Lab.
 */
export const BenchCategory = z.enum([
  "distractor_resilience",
  "pal_computation",
  "overthinking_control",
  "constraint_tax_two_pass",
  "extrinsic_code_repair",
  "hybrid_rag_identifier",
]);
export type BenchCategory = z.infer<typeof BenchCategory>;

export const BenchCaseInfo = z.strictObject({
  id: z.string(),
  category: BenchCategory,
  title: z.string(),
  researchCitation: z.string(),
  description: z.string(),
});
export type BenchCaseInfo = z.infer<typeof BenchCaseInfo>;

export const BenchArmOutput = z.strictObject({
  passed: z.boolean(),
  answerPreview: z.string(),
  reason: z.string(),
  tokensUsed: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  mechanismsUsed: z.array(z.string()),
});
export type BenchArmOutput = z.infer<typeof BenchArmOutput>;

export const BenchCaseResult = z.strictObject({
  caseId: z.string(),
  title: z.string(),
  category: BenchCategory,
  raw: BenchArmOutput,
  compound: BenchArmOutput,
});
export type BenchCaseResult = z.infer<typeof BenchCaseResult>;

export const BenchRunSummary = z.strictObject({
  provider: ProviderId,
  model: z.string(),
  totalCases: z.number().int().positive(),
  rawPassed: z.number().int().nonnegative(),
  compoundPassed: z.number().int().nonnegative(),
  rawAccuracyPct: z.number().min(0).max(100),
  compoundAccuracyPct: z.number().min(0).max(100),
  accuracyDeltaPct: z.number(),
  rawTotalTokens: z.number().int().nonnegative(),
  compoundTotalTokens: z.number().int().nonnegative(),
  rawTotalDurationMs: z.number().nonnegative(),
  compoundTotalDurationMs: z.number().nonnegative(),
  finishedAt: z.string(),
  results: z.array(BenchCaseResult),
});
export type BenchRunSummary = z.infer<typeof BenchRunSummary>;

export const RunBenchBody = z.strictObject({
  provider: ProviderId,
  model: z.string().min(1).max(200),
  caseIds: z.array(z.string().min(1).max(80)).min(1).max(20).optional(),
});
export type RunBenchBody = z.infer<typeof RunBenchBody>;

export const BenchStreamEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), totalCases: z.number().int().positive(), cases: z.array(BenchCaseInfo) }),
  z.strictObject({ type: z.literal("progress"), index: z.number().int().nonnegative(), caseId: z.string(), arm: z.enum(["raw", "compound"]) }),
  z.strictObject({ type: z.literal("case_done"), result: BenchCaseResult }),
  z.strictObject({ type: z.literal("done"), summary: BenchRunSummary }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type BenchStreamEvent = z.infer<typeof BenchStreamEvent>;
