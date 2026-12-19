import {
  AppError,
  countOutcomes,
  gradeOutcome,
  isAbortError,
  pairedDifference,
  type AnswerOutcome,
  type BenchArmOutput,
  type BenchArmTotals,
  type BenchCaseInfo,
  type BenchCaseResult,
  type BenchRunSummary,
  type BenchStreamEvent,
  type IntelligenceReceipt,
  type ProviderId,
  type UsageStats,
} from "@co/core";
import { answerInApp } from "./app-answer.ts";
import type { ChatService } from "./chat.ts";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import { runPalSql } from "./pal.ts";
import { READING_SET, type ReadingKind } from "./reading-set.ts";
import type { EngineScheduler } from "./scheduler.ts";
import type { Store } from "./store.ts";

/**
 * "Test my model": what does the app add to this model? Both sides get the same question and the same document. One
 * side is the model on its own, with the engine's default settings; the other is the app's own chat, as the user
 * would use it. Code grades the answer alone; tokens and time are reported beside it, never as part of the grade.
 */
const CALL_TIMEOUT_MS = 240_000;
const KEEP_ALIVE = "15m";
const SEED = 1;
const ANSWER_CHARS = 1_200;

interface BenchCase extends BenchCaseInfo {
  readonly document?: { readonly name: string; readonly content: string };
  grade(answer: string, signal: AbortSignal): Promise<AnswerOutcome>;
}

/** Which questions about each document are asked. Combining is asked about all of them: that is where models differ. */
const ALSO_ASKED: Readonly<Record<string, ReadingKind>> = {
  "sleep-trial": "one_place",
  minutes: "one_place",
  offers: "one_place",
  "grant-call": "one_place",
  lease: "not_there",
  survey: "not_there",
  "field-trial": "not_there",
  "compression-paper": "not_there",
};

const readingCases: readonly BenchCase[] = READING_SET.flatMap((d) => {
  const asked = [d.questions.find((q) => q.kind === "combine"), d.questions.find((q) => q.kind === ALSO_ASKED[d.id])].filter((q) => q !== undefined);
  return asked.map(
    (q): BenchCase => ({
      id: `${d.id}-${q.kind}`,
      category: q.kind,
      title: d.title,
      question: q.question,
      document: { name: `${d.title}.txt`, content: d.text },
      grade: async (answer) => gradeOutcome(answer, { facts: q.facts, unanswerable: q.kind === "not_there" }),
    }),
  );
});

const calculation = (id: string, title: string, question: string, fact: string): BenchCase => ({
  id,
  category: "calculation",
  title,
  question,
  grade: async (answer) => gradeOutcome(answer, { facts: [fact] }),
});

const BENCH_CASES: readonly BenchCase[] = [
  ...readingCases,
  calculation(
    "stock-count",
    "Stock count",
    "Northside Depot holds 640 server racks. Batch #4092 arrived on Tuesday (when ambient warehouse humidity was 62% and outdoor temperature was 19°C) adding 315 racks. Note that 48 unpainted display prototype racks sit in Southside Showroom across town and are not part of Northside's inventory, and 12 technicians each worked 8-hour shifts inspecting serial tags ending in 77. Later, Northside shipped 3 boxes of 45 racks each to clients, except 17 racks from that shipment were returned to Northside the same evening due to a scratch. How many racks are in Northside Depot now?",
    "837",
  ),
  calculation(
    "invoice",
    "Invoice with discounts",
    "Compute the exact grand total in EUR (rounded to 2 decimal places) for this invoice after line-item discounts and then adding 19% VAT on the discounted subtotal:\n- 17x NVMe drives @ 189.40 EUR each (7.5% line discount)\n- 23x ECC DIMMs @ 247.85 EUR each (12.25% line discount)\n- 6x PSU units @ 312.50 EUR each (no discount)\nReply with the final EUR number.",
    "11,728.10 | 11728.10 | 11728.1 | 11.728,10 | 11 728.10",
  ),
  // (7391 * 483) = 3,569,853, and 3,569,853 mod 99,991 = 70,168
  calculation("remainder", "Remainder", "What is (7391 * 483) % 99991? Reply with the exact integer.", "70168 | 70,168 | 70 168"),
  {
    id: "sql-report",
    category: "code",
    title: "SQL report",
    question:
      "Write a single fenced ```sql block compatible with SQLite that creates table `tickets(id INT, team TEXT, hours REAL)`, inserts rows `(1,'core',3.5),(2,'core',6.5),(3,'web',2.0),(4,'web',8.0),(5,'core',5.0)`, and selects `team, ROUND(AVG(hours), 1) AS avg_hours` for teams having `COUNT(*) >= 2` ordered by `team`.",
    async grade(answer, signal) {
      const sql = /```sql\r?\n([\s\S]*?)```/i.exec(answer)?.[1];
      if (!sql) return "wrong";
      const ran = await runPalSql({ query: sql }, signal);
      return ran.ok && ran.output.includes('"core"') && ran.output.includes('"web"') && ran.output.includes("5") ? "right" : "wrong";
    },
  },
];

const infoOf = ({ id, category, title, question }: BenchCase): BenchCaseInfo => ({ id, category, title, question });

/** What the app did for an answer, in plain words. */
export function mechanismsFrom(r: IntelligenceReceipt | null | undefined): string[] {
  if (!r) return [];
  return [
    ...(r.document ? [r.document.mode === "whole" ? "Read the document whole" : "Read the document in parts"] : []),
    ...(r.thinkingBudgetTokens > 0 ? ["Thought first"] : []),
    ...(r.palCalls?.length ? ["Calculated with code"] : []),
    ...(r.codeVerification?.repaired ? ["Repaired its code"] : []),
    ...(r.writingCheck?.repaired || r.claimCheck?.repaired || r.citationCheck?.repaired ? ["Corrected its answer after a check"] : []),
  ];
}

export interface BenchService {
  cases(): BenchCaseInfo[];
  run(providerId: ProviderId, model: string, caseIds: readonly string[] | undefined, emit: (ev: BenchStreamEvent) => void, signal: AbortSignal): Promise<BenchRunSummary>;
}

export function createBenchService(deps: { engines: EnginesService; scheduler: EngineScheduler; chat: ChatService; store: Store; log: Logger }): BenchService {
  type Answer = { readonly text: string; readonly tokens: number; readonly mechanisms: string[] };

  async function modelAlone(providerId: ProviderId, model: string, c: BenchCase, signal: AbortSignal): Promise<Answer> {
    const provider = deps.engines.provider(providerId)!;
    return deps.scheduler.enqueue(
      providerId,
      model,
      async () => {
        let text = "";
        let thinking = "";
        let usage: UsageStats = {};
        const content = c.document ? `${c.question}\n\n${c.document.name}:\n${c.document.content}` : c.question;
        const request = { model, messages: [{ role: "user" as const, content }], numCtx: deps.engines.defaultNumCtx(providerId, model), keepAlive: KEEP_ALIVE, seed: SEED };
        for await (const ev of provider.chat(request, signal)) {
          if (ev.type === "text") text += ev.delta;
          else if (ev.type === "thinking") thinking += ev.delta;
          else if (ev.type === "usage") usage = ev.usage;
        }
        return { text, tokens: usage.completionTokens ?? Math.ceil((text.length + thinking.length) / 3.5), mechanisms: [] };
      },
      { signal },
    );
  }

  async function withApp(provider: ProviderId, model: string, c: BenchCase, signal: AbortSignal): Promise<Answer> {
    const m = await answerInApp(deps, { content: c.question, provider, model, ...(c.document ? { attachment: c.document } : {}) }, { seed: SEED }, signal);
    return { text: m.content, tokens: m.usage?.completionTokens ?? Math.ceil((m.content.length + (m.thinking?.length ?? 0)) / 3.5), mechanisms: mechanismsFrom(m.receipt) };
  }

  /** A side that fails or runs out of time answered nothing, which counts as wrong; stopping the test stops it. */
  async function arm(c: BenchCase, answer: (signal: AbortSignal) => Promise<Answer>, signal: AbortSignal): Promise<BenchArmOutput> {
    const started = Date.now();
    const limit = AbortSignal.timeout(CALL_TIMEOUT_MS);
    try {
      const a = await answer(AbortSignal.any([signal, limit]));
      const durationMs = Date.now() - started;
      return { outcome: await c.grade(a.text, signal), answer: a.text.trim().slice(0, ANSWER_CHARS), tokensUsed: a.tokens, durationMs, mechanismsUsed: a.mechanisms, error: null };
    } catch (err) {
      if (signal.aborted || (isAbortError(err) && !limit.aborted)) throw err;
      // Not a wrong answer but a test that can't run at all.
      if (err instanceof AppError && (err.code === "forbidden" || err.code === "engine_unreachable")) throw err;
      const error = limit.aborted ? `No answer within ${CALL_TIMEOUT_MS / 60_000} minutes.` : err instanceof Error ? err.message : String(err);
      return { outcome: "wrong", answer: "", tokensUsed: 0, durationMs: Date.now() - started, mechanismsUsed: [], error };
    }
  }

  const totals = (arms: readonly BenchArmOutput[]): BenchArmTotals => ({
    outcomes: countOutcomes(arms.map((a) => a.outcome)),
    tokens: arms.reduce((s, a) => s + a.tokensUsed, 0),
    durationMs: arms.reduce((s, a) => s + a.durationMs, 0),
  });

  return {
    cases: () => BENCH_CASES.map(infoOf),

    async run(providerId, model, caseIds, emit, signal) {
      if (!deps.engines.provider(providerId)) throw new AppError("validation_failed", `Unknown engine "${providerId}".`);
      const selected = caseIds?.length ? BENCH_CASES.filter((c) => caseIds.includes(c.id)) : [...BENCH_CASES];
      if (selected.length === 0) throw new AppError("validation_failed", "No matching test questions selected.");
      emit({ type: "started", totalCases: selected.length, cases: selected.map(infoOf) });

      const results: BenchCaseResult[] = [];
      for (const [index, c] of selected.entries()) {
        emit({ type: "progress", index, caseId: c.id, arm: "raw" });
        const raw = await arm(c, (s) => modelAlone(providerId, model, c, s), signal);
        emit({ type: "progress", index, caseId: c.id, arm: "compound" });
        const compound = await arm(c, (s) => withApp(providerId, model, c, s), signal);
        const result: BenchCaseResult = { caseId: c.id, title: c.title, category: c.category, raw, compound };
        results.push(result);
        emit({ type: "case_done", result });
      }

      const score = (a: BenchArmOutput) => [a.outcome === "right" ? 1 : 0];
      const diff = pairedDifference(results.map((r) => ({ a: score(r.raw), b: score(r.compound) })))!;
      const summary: BenchRunSummary = {
        provider: providerId,
        model,
        totalCases: results.length,
        raw: totals(results.map((r) => r.raw)),
        compound: totals(results.map((r) => r.compound)),
        difference: diff.difference,
        low: diff.low,
        high: diff.high,
        verdict: diff.outcome,
        finishedAt: new Date().toISOString(),
        results,
      };
      deps.log.info("bench_finished", { model, raw: summary.raw.outcomes, compound: summary.compound.outcomes, verdict: summary.verdict });
      emit({ type: "done", summary });
      return summary;
    },
  };
}
