import { z } from "zod";
import {
  AppError,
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

/** P(X >= wins) for X ~ Binomial(wins + losses, 0.5): ties are dropped, as in the classic sign test. */
export function signTestP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  let p = 0;
  let coeff = 1; // C(n, 0)
  for (let k = 0; k <= n; k++) {
    if (k >= wins) p += coeff;
    coeff = (coeff * (n - k)) / (k + 1);
  }
  return p / 2 ** n;
}

/** Paired comparison of two result lists over the same cases and repeats, index by index. */
export function compareCandidate(baseline: readonly GoldenCaseResult[], candidate: readonly GoldenCaseResult[], proposal: ProfileProposal): HorologistCandidate {
  let wins = 0;
  let losses = 0;
  for (let i = 0; i < Math.min(baseline.length, candidate.length); i++) {
    const b = baseline[i]!.passed;
    const c = candidate[i]!.passed;
    if (c && !b) wins++;
    else if (b && !c) losses++;
  }
  const rate = (rs: readonly GoldenCaseResult[]) => (rs.length ? rs.filter((r) => r.passed).length / rs.length : 0);
  return {
    proposal,
    baselinePassRate: rate(baseline),
    candidatePassRate: rate(candidate),
    wins,
    losses,
    significant: wins > losses && signTestP(wins, losses) < SIGNIFICANCE,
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
          { model: ref.model, messages: [{ role: "user", content: prompt }], format: schema, maxTokens: 1_200, numCtx: 8_192, keepAlive: "15m" },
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
        throw new AppError("validation_failed", `There are no golden cases for the ${body.role} prompt yet. Pin a task plan or add a ${caseRole ?? body.role} case first.`);
      }
      const current = deps.profiles.getOverride(ref.model);
      emit({ type: "started", cases: cases.length, budget: body.budget, estimateMs: cases.length * body.repeats * (body.budget + 1) * EST_MS_PER_CALL });

      const baseline = await deps.golden.runCases(ref, cases, { override: current, repeats: body.repeats }, signal);
      const buckets = failureBuckets(baseline);
      const baselineRate = baseline.filter((r) => r.passed).length / baseline.length;
      emit({ type: "baseline", passRate: baselineRate, buckets });
      if (baseline.every((r) => r.passed)) {
        emit({ type: "done", best: null });
        return;
      }

      const failures = baseline
        .filter((r) => !r.passed)
        .slice(0, 4)
        .map((r) => ({ title: cases.find((c) => c.id === r.caseId)?.title ?? r.caseId, failures: r.failures, answer: r.answerPreview }));
      const rejected: string[] = [];
      let best: HorologistCandidate | null = null;
      for (let k = 0; k < body.budget; k++) {
        const proposed = await propose(ref, buildProposalPrompt({ role: body.role, current: current?.instructions?.[body.role], buckets, failures, rejected }), signal);
        if (!proposed) continue;
        const proposal: ProfileProposal = { role: body.role, instructions: proposed.instructions, rationale: proposed.rationale };
        const candidateOverride: ProfileOverride = {
          model: ref.model,
          revision: (current?.revision ?? 0) + 1,
          ...(current?.thinking ? { thinking: current.thinking } : {}),
          ...(current?.instruct ? { instruct: current.instruct } : {}),
          instructions: { ...(current?.instructions ?? {}), [body.role]: proposed.instructions },
          updatedAt: new Date().toISOString(),
        };
        const results = await deps.golden.runCases(ref, cases, { override: candidateOverride, repeats: body.repeats }, signal);
        const candidate = compareCandidate(baseline, results, proposal);
        emit({ type: "candidate", index: k, candidate });
        if (candidate.significant && (!best || candidate.candidatePassRate > best.candidatePassRate)) best = candidate;
        if (!candidate.significant) rejected.push(proposed.instructions.slice(0, 200));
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
