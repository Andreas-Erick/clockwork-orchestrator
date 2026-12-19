import { z } from "zod";
import { ProviderId } from "./schemas.ts";
import { PromptRole, Sampling } from "./profiles.ts";

/**
 * Regression Bench contracts (research 5.1): a golden set of cases, graded deterministically, with every run
 * stored so a model, quant, profile or engine change can be compared against the last result.
 */

/** Deterministic graders, in a promptfoo-like vocabulary. Never a model judging a model. */
export const GoldenAssertion = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("contains"), value: z.string().min(1).max(400), caseSensitive: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("not_contains"), value: z.string().min(1).max(400), caseSensitive: z.boolean().optional() }),
  z.strictObject({ kind: z.literal("regex"), pattern: z.string().min(1).max(400) }),
  z.strictObject({ kind: z.literal("number_close"), value: z.number(), tolerance: z.number().nonnegative().max(1e9) }),
  /** Says that it doesn't know, or that the given text doesn't say: for questions without an answer. */
  z.strictObject({ kind: z.literal("declines") }),
  z.strictObject({ kind: z.literal("json_valid") }),
  z.strictObject({ kind: z.literal("code_verified") }),
  z.strictObject({ kind: z.literal("plan_valid") }),
  z.strictObject({ kind: z.literal("plan_uses_tool"), tool: z.string().min(1).max(64) }),
  z.strictObject({ kind: z.literal("plan_max_steps"), max: z.number().int().min(1).max(8) }),
  z.strictObject({ kind: z.literal("report_outcome"), outcome: z.enum(["completed", "blocked"]) }),
]);
export type GoldenAssertion = z.infer<typeof GoldenAssertion>;

export const GoldenCaseRole = z.enum(["chat", "planner", "report"]);
export type GoldenCaseRole = z.infer<typeof GoldenCaseRole>;

export const GoldenCaseInput = z.strictObject({
  /** chat: the user's message. planner: the task goal. report: the step goal. */
  prompt: z.string().min(1).max(20_000),
  /** planner: the workspace map captured when the case was pinned. report: what the worker said. */
  context: z.string().max(40_000).optional(),
  readOnly: z.boolean().optional(),
});
export type GoldenCaseInput = z.infer<typeof GoldenCaseInput>;

export const GoldenCase = z.strictObject({
  id: z.string().uuid(),
  title: z.string().min(1).max(200),
  role: GoldenCaseRole,
  input: GoldenCaseInput,
  assertions: z.array(GoldenAssertion).min(1).max(12),
  source: z.enum(["builtin", "pinned_chat", "pinned_task", "user"]),
  createdAt: z.string(),
});
export type GoldenCase = z.infer<typeof GoldenCase>;

export const CreateGoldenCaseBody = z.strictObject({
  title: z.string().trim().min(1).max(200),
  role: GoldenCaseRole,
  input: GoldenCaseInput,
  assertions: z.array(GoldenAssertion).min(1).max(12),
  source: z.enum(["pinned_chat", "pinned_task", "user"]).default("user"),
});
export type CreateGoldenCaseBody = z.infer<typeof CreateGoldenCaseBody>;

export const GoldenCaseResult = z.strictObject({
  caseId: z.string(),
  passed: z.boolean(),
  /** One line per failed assertion. */
  failures: z.array(z.string()),
  /** Coarse failure bucket for the Horologist's error taxonomy. */
  category: z.enum(["pass", "schema_invalid", "wrong_tool", "assertion_failed", "error"]),
  answerPreview: z.string(),
  confidence: z.number().min(0).max(1).nullable(),
  tokens: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
});
export type GoldenCaseResult = z.infer<typeof GoldenCaseResult>;

export const GoldenRun = z.strictObject({
  id: z.string().uuid(),
  provider: ProviderId,
  model: z.string(),
  quantization: z.string().nullable(),
  profile: z.string(),
  engineVersion: z.string().nullable(),
  purpose: z.enum(["bench", "optimizer"]),
  passed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  results: z.array(GoldenCaseResult),
  startedAt: z.string(),
  finishedAt: z.string(),
});
export type GoldenRun = z.infer<typeof GoldenRun>;

/** Per-case change against the previous stored run of the same model. */
export const GoldenRunDiff = z.strictObject({
  previousRunId: z.string().uuid().nullable(),
  fixed: z.array(z.string()),
  regressed: z.array(z.string()),
  added: z.array(z.string()),
});
export type GoldenRunDiff = z.infer<typeof GoldenRunDiff>;

export const RunGoldenBody = z.strictObject({
  provider: ProviderId,
  model: z.string().min(1).max(200),
  caseIds: z.array(z.string().uuid()).min(1).max(200).optional(),
});

/** Chronometer Certificate: a model passed the golden set above the bar on a given engine version. */
export const CERTIFICATE_PASS_RATE = 0.8;
export const Certificate = z.strictObject({
  provider: ProviderId,
  model: z.string(),
  status: z.enum(["certified", "recertify", "failed", "none"]),
  passRate: z.number().min(0).max(1).nullable(),
  runId: z.string().uuid().nullable(),
  certifiedAt: z.string().nullable(),
  engineVersion: z.string().nullable(),
  /** Why "recertify": the engine version, profile or golden set changed since the run. */
  reason: z.string().nullable(),
});
export type Certificate = z.infer<typeof Certificate>;

export const CalibrationStats = z.strictObject({
  provider: ProviderId,
  model: z.string(),
  samples: z.number().int().nonnegative(),
  meanConfidence: z.number().min(0).max(1),
  passRate: z.number().min(0).max(1),
  /** Positive: the model claims more confidence than its pass rate earns. */
  overconfidencePct: z.number(),
  escalationThreshold: z.number().min(0).max(1).nullable(),
});
export type CalibrationStats = z.infer<typeof CalibrationStats>;

export const GoldenStreamEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), total: z.number().int().nonnegative() }),
  z.strictObject({ type: z.literal("case_done"), index: z.number().int().nonnegative(), result: GoldenCaseResult }),
  z.strictObject({ type: z.literal("done"), run: GoldenRun, diff: GoldenRunDiff, certificate: Certificate }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type GoldenStreamEvent = z.infer<typeof GoldenStreamEvent>;

// ---------- Horologist (prompt optimiser, research 3.4) ----------

/** One proposed adjustment to a model's profile: extra role instructions and/or sampler values. */
export const ProfileProposal = z.strictObject({
  role: PromptRole,
  instructions: z.string().max(1500),
  sampling: Sampling.optional(),
  rationale: z.string().max(600),
});
export type ProfileProposal = z.infer<typeof ProfileProposal>;

export const HorologistCandidate = z.strictObject({
  proposal: ProfileProposal,
  /** Pass rate of the baseline and of this candidate over the same cases and repeats. */
  baselinePassRate: z.number().min(0).max(1),
  candidatePassRate: z.number().min(0).max(1),
  /** Cases it passed more, or less, often than the baseline. The gain counts only when it clears the sign test. */
  wins: z.number().int().nonnegative(),
  losses: z.number().int().nonnegative(),
  significant: z.boolean(),
});
export type HorologistCandidate = z.infer<typeof HorologistCandidate>;

export const RunHorologistBody = z.strictObject({
  provider: ProviderId,
  model: z.string().min(1).max(200),
  role: PromptRole,
  /** How many candidate edits to try (each one reruns the matching cases). */
  budget: z.number().int().min(1).max(12).default(6),
  repeats: z.number().int().min(1).max(5).default(3),
});
export type RunHorologistBody = z.infer<typeof RunHorologistBody>;

export const HorologistStreamEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("started"), cases: z.number().int().nonnegative(), budget: z.number().int().positive(), estimateMs: z.number().nonnegative() }),
  z.strictObject({ type: z.literal("baseline"), passRate: z.number().min(0).max(1), buckets: z.record(z.string(), z.number().int()) }),
  z.strictObject({ type: z.literal("candidate"), index: z.number().int().nonnegative(), candidate: HorologistCandidate }),
  /** The winner is run once more against the original, on cases that weren't used to pick it. */
  z.strictObject({ type: z.literal("confirming"), cases: z.number().int().positive() }),
  z.strictObject({ type: z.literal("confirmed"), ok: z.boolean(), wins: z.number().int().nonnegative(), losses: z.number().int().nonnegative(), cases: z.number().int().positive() }),
  z.strictObject({ type: z.literal("done"), best: HorologistCandidate.nullable() }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type HorologistStreamEvent = z.infer<typeof HorologistStreamEvent>;

export const AcceptProposalBody = z.strictObject({
  model: z.string().min(1).max(200),
  proposal: ProfileProposal,
});
