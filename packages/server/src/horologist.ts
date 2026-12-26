import { z } from "zod";
import {
  AppError,
  signTestP,
  type GoldenCase,
  type GoldenCaseResult,
  type HorologistCandidate,
  type HorologistStreamEvent,
  type ModelRef,
  type ProfileOverride,
  type ProfileProposal,
  type PromptRole,
  type RunHorologistBody,
} from "@co/core";
import { REPORT_SYSTEM, PLANNER_ROLE_LINES, extractJson } from "./delegation.ts";
import type { EnginesService } from "./engines.ts";
import type { GoldenService } from "./golden.ts";
import type { Logger } from "./log.ts";
import type { ProfileRegistry } from "./profiles.ts";
import type { EngineScheduler } from "./scheduler.ts";

/**
 * The Horologist (research 3.4): prompt optimisation on the user's golden set, in the spirit of
 * error-taxonomy-guided optimisation (arXiv 2602.00997) and GEPA's reflective edits (arXiv 2507.19457).
 * Run the golden set, bucket the failures, ask the model for one instruction edit aimed at the largest bucket,
 * re-run, and keep the edit only if paired results clear a sign test. Nothing is applied: the best candidate is
 * offered to the user, who accepts it into the model's profile.
 */
const PROPOSAL_TIMEOUT_MS = 180_000;
/** One-sided sign-test p-value a candidate must beat to count as a real gain over sampling noise. */
export const SIGNIFICANCE = 0.1;
/** Rough wall time per golden-case call, used only for the up-front estimate. */
const EST_MS_PER_CALL = 8_000;

const Proposal = z.strictObject({ rationale: z.string().max(600), instructions: z.string().min(3).max(1500) });

/** Which golden-case role exercises each prompt role. The worker prompt has no golden cases yet. */
const CASE_ROLE: Record<PromptRole, GoldenCase["role"] | null> = { planner: "planner", report: "report", worker: null };

/** Cases kept aside to confirm the winner: at least four, the fewest that can clear the sign test. */
const CONFIRM_CASES = 4;

/** Trying several changes gives luck several chances, so each must clear a share of the threshold. */
export const thresholdFor = (budget: number): number => SIGNIFICANCE / budget;

/** The fewest cases that could show a real gain with this many tries: below it, a run can only waste time. */
export function casesNeeded(budget: number): number {
  let wins = 1;
  while (signTestP(wins, 0) >= thresholdFor(budget)) wins++;
  return wins + CONFIRM_CASES;
}

/** Splits the cases: one part picks the best change, the other, never used for picking, confirms it. */
export function splitCases<T>(cases: readonly T[]): { choose: T[]; confirm: T[] } {
  const size = Math.max(CONFIRM_CASES, Math.floor(cases.length / 3));
  const every = cases.length / size;
  const confirmAt = new Set(Array.from({ length: size }, (_, i) => Math.floor(i * every)));
  return { choose: cases.filter((_, i) => !confirmAt.has(i)), confirm: cases.filter((_, i) => confirmAt.has(i)) };
}

/**
 * Paired comparison over the same cases. Repeats of a case are one observation, not several: they are averaged first,
 * and a case counts as a win only when the candidate passed it more often than the baseline.
 */
export function compareCandidate(baseline: readonly GoldenCaseResult[], candidate: readonly GoldenCaseResult[], proposal: ProfileProposal, threshold = SIGNIFICANCE): HorologistCandidate {
  const rates = (rs: readonly GoldenCaseResult[]) => {
    const byCase = new Map<string, { passed: number; total: number }>();
    for (const r of rs) {
      const c = byCase.get(r.caseId) ?? { passed: 0, total: 0 };
      c.passed += r.passed ? 1 : 0;
      c.total++;
      byCase.set(r.caseId, c);
    }
    return byCase;
  };
  const before = rates(baseline);
  const after = rates(candidate);
  let wins = 0;
  let losses = 0;
  for (const [id, b] of before) {
    const c = after.get(id);
    if (!c) continue;
    const gain = c.passed / c.total - b.passed / b.total;
    if (gain > 0) wins++;
    else if (gain < 0) losses++;
  }
  const rate = (rs: readonly GoldenCaseResult[]) => (rs.length ? rs.filter((r) => r.passed).length / rs.length : 0);
  return {
    proposal,
    baselinePassRate: rate(baseline),
    candidatePassRate: rate(candidate),
    wins,
    losses,
    significant: wins > losses && signTestP(wins, losses) < threshold,
  };
}

export function failureBuckets(results: readonly GoldenCaseResult[]): Record<string, number> {
  const buckets: Record<string, number> = {};
  for (const r of results) if (!r.passed) buckets[r.category] = (buckets[r.category] ?? 0) + 1;
  return buckets;
}

function rolePrompt(role: PromptRole): string {
  return role === "planner" ? PLANNER_ROLE_LINES.join("\n") : role === "report" ? REPORT_SYSTEM : "";
}

export function buildProposalPrompt(opts: {
  role: PromptRole;
  current: string | undefined;
  buckets: Record<string, number>;
  failures: readonly { title: string; failures: readonly string[]; answer: string }[];
  rejected: readonly string[];
}): string {
  const largest = Object.entries(opts.buckets).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "assertion_failed";
  return [
    `A small local model follows this ${opts.role} prompt:`,
    "<prompt>",
    rolePrompt(opts.role),
    "</prompt>",
    opts.current ? `It already has these extra instructions:\n<extra>\n${opts.current}\n</extra>` : "It has no extra instructions yet.",
    `On a test set, its most common failure type is "${largest}". Failure counts: ${JSON.stringify(opts.buckets)}.`,
    "Failed examples:",
    ...opts.failures.map((f, i) => `${i + 1}. ${f.title}\n   Problems: ${f.failures.join(" ")}\n   Its answer began: ${f.answer.slice(0, 300)}`),
    opts.rejected.length ? `These extra instructions were already tried and did not help, so propose something different:\n${opts.rejected.map((r) => `- ${r}`).join("\n")}` : "",
    "Write the complete replacement for the extra instructions: at most 5 short, concrete sentences that fix the most common failure without breaking what works. Do not restate the prompt. Return JSON with rationale first, then instructions.",
  ]
    .filter(Boolean)
    .join("\n");
}

export interface HorologistService {
  run(body: RunHorologistBody, emit: (e: HorologistStreamEvent) => void, signal: AbortSignal): Promise<void>;
  accept(model: string, proposal: ProfileProposal): ProfileOverride;
}

export function createHorologist(deps: {
  golden: GoldenService;
  engines: EnginesService;
  scheduler: EngineScheduler;
  profiles: ProfileRegistry;
  log: Logger;
}): HorologistService {
  async function propose(ref: ModelRef, prompt: string, signal: AbortSignal): Promise<z.infer<typeof Proposal> | null> {
    const provider = deps.engines.provider(ref.provider);
    if (!provider) throw new AppError("validation_failed", `Unknown engine "${ref.provider}".`);
    const schema = z.toJSONSchema(Proposal) as Record<string, unknown>;
    delete schema["$schema"];
    const text = await deps.scheduler.enqueue(
      ref.provider,
      ref.model,
      async () => {
        let out = "";
        const callSignal = AbortSignal.any([signal, AbortSignal.timeout(PROPOSAL_TIMEOUT_MS)]);
        for await (const ev of provider.chat(
          { model: ref.model, messages: [{ role: "user", content: prompt }], format: schema, maxTokens: 1_200, numCtx: deps.engines.defaultNumCtx(ref.provider, ref.model), keepAlive: "15m" },
          callSignal,
        )) {
          if (ev.type === "text") out += ev.delta;
        }
        return out;
      },
      { signal },
    );
    try {
      const parsed = Proposal.safeParse(extractJson(text));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  return {
    async run(body, emit, signal) {
      const ref: ModelRef = { provider: body.provider, model: body.model };
      const caseRole = CASE_ROLE[body.role];
      const cases = caseRole ? deps.golden.listCases().filter((c) => c.role === caseRole) : [];
      if (cases.length === 0) {
        throw new AppError("validation_failed", `You have no test questions for these instructions yet. ${caseRole === "chat" ? "Add one, or save one from a chat answer." : "Save one from a finished task first."}`);
      }
      const current = deps.profiles.getOverride(ref.model);
      const enough = cases.length >= casesNeeded(body.budget);
      const { choose, confirm } = enough ? splitCases(cases) : { choose: cases, confirm: [] };
      emit({ type: "started", cases: cases.length, budget: body.budget, estimateMs: (choose.length * (body.budget + 1) + confirm.length * 2) * body.repeats * EST_MS_PER_CALL });

      const baseline = await deps.golden.runCases(ref, choose, { override: current, repeats: body.repeats }, signal);
      const buckets = failureBuckets(baseline);
      const baselineRate = baseline.filter((r) => r.passed).length / baseline.length;
      emit({ type: "baseline", passRate: baselineRate, buckets });
      if (baseline.every((r) => r.passed)) {
        emit({ type: "done", best: null });
        return;
      }
      if (!enough) {
        throw new AppError(
          "validation_failed",
          `With ${cases.length} case${cases.length === 1 ? "" : "s"}, a real gain can't be told from luck. Trying ${body.budget} change${body.budget === 1 ? "" : "s"} needs at least ${casesNeeded(body.budget)} cases. Pin more, or try fewer changes.`,
        );
      }

      const failures = baseline
        .filter((r) => !r.passed)
        .slice(0, 4)
        .map((r) => ({ title: choose.find((c) => c.id === r.caseId)?.title ?? r.caseId, failures: r.failures, answer: r.answerPreview }));
      const overrideWith = (instructions: string): ProfileOverride => ({
        model: ref.model,
        revision: (current?.revision ?? 0) + 1,
        ...(current?.thinking ? { thinking: current.thinking } : {}),
        ...(current?.instruct ? { instruct: current.instruct } : {}),
        instructions: { ...(current?.instructions ?? {}), [body.role]: instructions },
        updatedAt: new Date().toISOString(),
      });
      const rejected: string[] = [];
      let best: HorologistCandidate | null = null;
      for (let k = 0; k < body.budget; k++) {
        const proposed = await propose(ref, buildProposalPrompt({ role: body.role, current: current?.instructions?.[body.role], buckets, failures, rejected }), signal);
        if (!proposed) continue;
        const proposal: ProfileProposal = { role: body.role, instructions: proposed.instructions, rationale: proposed.rationale };
        const candidateOverride = overrideWith(proposed.instructions);
        const results = await deps.golden.runCases(ref, choose, { override: candidateOverride, repeats: body.repeats }, signal);
        const candidate = compareCandidate(baseline, results, proposal, thresholdFor(body.budget));
        emit({ type: "candidate", index: k, candidate });
        if (candidate.significant && (!best || candidate.candidatePassRate > best.candidatePassRate)) best = candidate;
        if (!candidate.significant) rejected.push(proposed.instructions.slice(0, 200));
      }
      if (best) {
        // The best of several tries is partly lucky, so it has to win again on cases that didn't help pick it.
        emit({ type: "confirming", cases: confirm.length });
        const before = await deps.golden.runCases(ref, confirm, { override: current, repeats: body.repeats }, signal);
        const after = await deps.golden.runCases(ref, confirm, { override: overrideWith(best.proposal.instructions), repeats: body.repeats }, signal);
        const check = compareCandidate(before, after, best.proposal);
        emit({ type: "confirmed", ok: check.significant, wins: check.wins, losses: check.losses, cases: confirm.length });
        if (!check.significant) best = null;
      }
      deps.log.info("horologist_finished", { model: ref.model, role: body.role, baseline: baselineRate, best: best?.candidatePassRate ?? null });
      emit({ type: "done", best });
    },

    accept(model, proposal) {
      const current = deps.profiles.getOverride(model);
      const mode = proposal.role === "planner" ? "thinking" : "instruct";
      return deps.profiles.saveOverride({
        model,
        ...(current?.thinking ? { thinking: current.thinking } : {}),
        ...(current?.instruct ? { instruct: current.instruct } : {}),
        ...(proposal.sampling ? { [mode]: { ...(current?.[mode] ?? {}), ...proposal.sampling } } : {}),
        instructions: { ...(current?.instructions ?? {}), [proposal.role]: proposal.instructions },
        note: proposal.rationale.slice(0, 400),
      });
    },
  };
}
