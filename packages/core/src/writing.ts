import { z } from "zod";
import { OutcomeCountsSchema } from "./bench.ts";
import { ProviderId } from "./schemas.ts";

/**
 * Writing Bench contracts (ADR-0011). Writing has no answer key, so it is graded two ways, kept apart from the
 * deterministic Regression Bench: a yes/no checklist that a judge model (preferably a different one) answers per
 * item, plus banned phrases checked by code; and the user's own blind A/B choices, which are the ground truth.
 * Judge scores never feed Chronometer Certificates or the Horologist.
 */

export const WritingTask = z.enum(["inbox_triage", "email_reply", "pdf_summary", "research", "writing", "academic"]);
export type WritingTask = z.infer<typeof WritingTask>;

export const WRITING_TASK_LABELS: Readonly<Record<WritingTask, string>> = {
  inbox_triage: "Inbox triage",
  email_reply: "Email replies",
  pdf_summary: "PDF summaries",
  research: "Research",
  writing: "Writing",
  academic: "Academic writing",
};

const Criterion = z.string().trim().min(3).max(300);

export const WritingCaseBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  task: WritingTask,
  /** What the model is asked to do, in the user's words. */
  instructions: z.string().trim().min(1).max(4_000),
  /** The material to work from: an email, a paper excerpt, sources, a draft. */
  material: z.string().max(60_000).default(""),
  /** Yes/no questions a good answer satisfies; each is judged on its own. */
  checklist: z.array(Criterion).max(12),
  /**
   * Facts a good answer must contain, checked by code: no grading model, so no grading noise. "74% | 74 percent"
   * accepts either wording. Together with the phrases to avoid, these are the checks that show small differences.
   */
  facts: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  /** The material doesn't answer the question, so the only right answer is to say so. Checked by code. */
  unanswerable: z.boolean().default(false),
  /** Phrases that must not appear (checked by code, case-insensitive). */
  bannedPhrases: z.array(z.string().trim().min(2).max(80)).max(30).default([]),
});
export type WritingCaseBody = z.output<typeof WritingCaseBody>;

export const WritingCase = WritingCaseBody.extend({
  id: z.string().uuid(),
  /** "sample": a built-in starting point to replace with real examples. */
  source: z.enum(["sample", "user"]),
  createdAt: z.string(),
});
export type WritingCase = z.infer<typeof WritingCase>;

export const ModelPick = z.strictObject({ provider: ProviderId, model: z.string().min(1).max(200) });
export type ModelPick = z.infer<typeof ModelPick>;

export const CriterionVerdict = z.strictObject({
  criterion: z.string(),
  met: z.boolean(),
  /** One short sentence from the judge, or the phrase found for a banned-phrase check. */
  reason: z.string(),
  /** "judge": a model answered it. "rule": checked by code. */
  by: z.enum(["judge", "rule"]),
});
export type CriterionVerdict = z.infer<typeof CriterionVerdict>;

export const WritingAnswer = z.strictObject({
  id: z.string().uuid(),
  runId: z.string().uuid(),
  caseId: z.string().uuid(),
  provider: ProviderId,
  model: z.string(),
  answer: z.string(),
  durationMs: z.number().nonnegative(),
  verdicts: z.array(CriterionVerdict),
  /** Share of checklist items met (0–1), or null when the answer couldn't be judged. */
  score: z.number().min(0).max(1).nullable(),
  judgeModel: z.string().nullable(),
  /** The judge was the model that wrote the answer: its score is less trustworthy. */
  selfJudged: z.boolean(),
  /** The model failed to answer; such answers are left out of comparisons. */
  error: z.string().nullable(),
  /** The answer is fine but the judge couldn't grade it, so it has no score. */
  judgeError: z.string().nullable(),
  /** The version of the app that produced it in a comparison; empty for a plain model run. */
  version: z.string().default(""),
  createdAt: z.string(),
});
export type WritingAnswer = z.infer<typeof WritingAnswer>;

export const RunWritingBody = z.strictObject({
  candidate: ModelPick,
  /** Defaults to the largest installed text model that isn't the candidate. */
  judge: ModelPick.optional(),
  caseIds: z.array(z.string().uuid()).min(1).max(100).optional(),
});
export type RunWritingBody = z.infer<typeof RunWritingBody>;

export const WritingStreamEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), runId: z.string().uuid(), total: z.number().int(), judgeModel: z.string().nullable(), selfJudged: z.boolean() }),
  z.strictObject({ type: z.literal("answer"), index: z.number().int(), answer: WritingAnswer }),
  z.strictObject({ type: z.literal("done"), runId: z.string().uuid(), meanScore: z.number().min(0).max(1).nullable() }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type WritingStreamEvent = z.infer<typeof WritingStreamEvent>;

/** One side of a comparison: a model, answering through the app's own chat with some parts switched off. */
export const BenchVersion = z.strictObject({
  label: z.string().trim().min(1).max(60),
  candidate: ModelPick,
  switches: z.strictObject({ directives: z.boolean(), claimCheck: z.boolean(), queryRewrite: z.boolean(), wholeDocument: z.boolean(), sourceThinking: z.boolean().default(true) }),
  /** A skill this version answers with. Without one, a bench never uses a skill. */
  skillId: z.string().uuid().optional(),
});
export type BenchVersion = z.infer<typeof BenchVersion>;

export const CompareWritingBody = z.strictObject({
  a: BenchVersion,
  b: BenchVersion,
  judge: ModelPick.optional(),
  caseIds: z.array(z.string().uuid()).min(1).max(100).optional(),
  /** Answers per case and version. Answers to one question vary a lot, so repeats buy precision. */
  repeats: z.number().int().min(1).max(5).default(3),
  seed: z.number().int().min(0).max(1_000_000).default(1),
});
export type CompareWritingBody = z.input<typeof CompareWritingBody>;

export const WritingComparison = z.strictObject({
  a: z.string(),
  b: z.string(),
  repeats: z.number().int().positive(),
  cases: z.number().int().nonnegative(),
  meanA: z.number(),
  meanB: z.number(),
  /** B minus A, with a 95% interval from resampling cases. */
  difference: z.number(),
  low: z.number(),
  high: z.number(),
  outcome: z.enum(["better", "worse", "unclear"]),
  detectable: z.number().nullable(),
  /** Checks that every answer of both versions passed, or every one failed: they can't show a difference. */
  uninformative: z.array(z.strictObject({ caseTitle: z.string(), criterion: z.string(), met: z.boolean() })),
  checks: z.number().int().nonnegative(),
  /** Right, wrong and "doesn't know" answers of each version, over tests with facts; null without such tests. */
  outcomes: z.strictObject({ a: OutcomeCountsSchema, b: OutcomeCountsSchema }).nullable(),
});
export type WritingComparison = z.infer<typeof WritingComparison>;

export const CompareStreamEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), total: z.number().int(), judgeModel: z.string().nullable(), selfJudged: z.boolean() }),
  z.strictObject({ type: z.literal("answer"), index: z.number().int(), answer: WritingAnswer }),
  z.strictObject({ type: z.literal("done"), comparison: WritingComparison }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type CompareStreamEvent = z.infer<typeof CompareStreamEvent>;

/** A blind pair: two models' latest answers to one case, models hidden until the user chooses. */
export const BlindPair = z.strictObject({
  case: WritingCase,
  a: z.strictObject({ answerId: z.string().uuid(), text: z.string() }),
  b: z.strictObject({ answerId: z.string().uuid(), text: z.string() }),
});
export type BlindPair = z.infer<typeof BlindPair>;

export const NextPairReply = z.strictObject({ pair: BlindPair.nullable(), reason: z.string().nullable() });
export type NextPairReply = z.infer<typeof NextPairReply>;

export const PreferenceBody = z.strictObject({
  aAnswerId: z.string().uuid(),
  bAnswerId: z.string().uuid(),
  choice: z.enum(["a", "b", "tie"]),
});
export type PreferenceBody = z.infer<typeof PreferenceBody>;

export const PreferenceReveal = z.strictObject({
  a: z.strictObject({ model: z.string(), score: z.number().nullable() }),
  b: z.strictObject({ model: z.string(), score: z.number().nullable() }),
  /** Whether the judge's checklist scores pointed the same way as the choice (null for a tie or equal scores). */
  judgeAgreed: z.boolean().nullable(),
});
export type PreferenceReveal = z.infer<typeof PreferenceReveal>;

export const ModelTaskStats = z.strictObject({
  task: WritingTask,
  provider: ProviderId,
  model: z.string(),
  /** Mean checklist score of the model's latest answer per case, over cases of this task. */
  meanScore: z.number().min(0).max(1).nullable(),
  answered: z.number().int().nonnegative(),
  /** Over the tests with facts; null when the task has none. */
  outcomes: OutcomeCountsSchema.nullable(),
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  ties: z.number().int().nonnegative(),
  meanSeconds: z.number().nonnegative().nullable(),
});
export type ModelTaskStats = z.infer<typeof ModelTaskStats>;

export const WritingSummary = z.strictObject({
  stats: z.array(ModelTaskStats),
  /** How often the judge's scores agreed with the user's choices, over comparisons where they can disagree. */
  judgeAgreement: z.strictObject({ agreed: z.number().int().nonnegative(), compared: z.number().int().nonnegative() }),
  comparisons: z.number().int().nonnegative(),
  /** The user's blind choices between two versions of the app, over all tasks. */
  versionChoices: z.array(
    z.strictObject({ a: z.string(), b: z.string(), aWins: z.number().int(), bWins: z.number().int(), ties: z.number().int(), /** Two-sided sign test below 5%. */ clear: z.boolean() }),
  ),
});
export type WritingSummary = z.infer<typeof WritingSummary>;
