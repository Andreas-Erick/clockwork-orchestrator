import { z } from "zod";
import { ProviderId } from "./schemas.ts";

/**
 * Contracts for "Test my model": the same questions, with the same documents, answered by the model alone and by the
 * app. Only the answer is graded, by code; tokens and time are shown beside it.
 */
export const BenchCategory = z.enum(["one_place", "combine", "not_there", "calculation", "code"]);
export type BenchCategory = z.infer<typeof BenchCategory>;

export const BENCH_CATEGORY_LABELS: Readonly<Record<BenchCategory, string>> = {
  one_place: "Find it in a document",
  combine: "Combine parts of a document",
  not_there: "Notice that the answer isn't there",
  calculation: "Calculate",
  code: "Write working code",
};

export const BenchCaseInfo = z.strictObject({
  id: z.string(),
  category: BenchCategory,
  title: z.string(),
  question: z.string(),
});
export type BenchCaseInfo = z.infer<typeof BenchCaseInfo>;

export const AnswerOutcomeSchema = z.enum(["right", "wrong", "declined"]);
export const OutcomeCountsSchema = z.strictObject({
  right: z.number().int().nonnegative(),
  wrong: z.number().int().nonnegative(),
  /** Said it didn't know, or that the material doesn't say, although there was an answer. */
  declined: z.number().int().nonnegative(),
});

export const BenchArmOutput = z.strictObject({
  outcome: AnswerOutcomeSchema,
  answer: z.string(),
  tokensUsed: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
  /** What the app did for this answer, read from its receipt; empty for the model alone. */
  mechanismsUsed: z.array(z.string()),
  /** The side gave no answer (an engine error or the time limit). It counts as wrong. */
  error: z.string().nullable(),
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

export const BenchArmTotals = z.strictObject({ outcomes: OutcomeCountsSchema, tokens: z.number().int().nonnegative(), durationMs: z.number().nonnegative() });
export type BenchArmTotals = z.infer<typeof BenchArmTotals>;

export const BenchRunSummary = z.strictObject({
  provider: ProviderId,
  model: z.string(),
  totalCases: z.number().int().positive(),
  raw: BenchArmTotals,
  compound: BenchArmTotals,
  /** Share of right answers, app minus model alone, with a 95% interval. "unclear" means the run can't tell them apart. */
  difference: z.number(),
  low: z.number(),
  high: z.number(),
  verdict: z.enum(["better", "worse", "unclear"]),
  finishedAt: z.string(),
  results: z.array(BenchCaseResult),
});
export type BenchRunSummary = z.infer<typeof BenchRunSummary>;

export const RunBenchBody = z.strictObject({
  provider: ProviderId,
  model: z.string().min(1).max(200),
  caseIds: z.array(z.string().min(1).max(80)).min(1).max(100).optional(),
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
