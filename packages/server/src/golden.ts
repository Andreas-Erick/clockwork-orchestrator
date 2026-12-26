import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  AppError,
  CERTIFICATE_PASS_RATE,
  GoldenAssertion,
  GoldenCase,
  GoldenCaseInput,
  GoldenCaseResult,
  GoldenRun,
  Plan,
  SubtaskReport,
  declinesToAnswer,
  isAbortError,
  type Certificate,
  type ChatMessage,
  type ChatRequest,
  type CreateGoldenCaseBody,
  type GoldenCaseRole,
  type GoldenRunDiff,
  type GoldenStreamEvent,
  type ModelRef,
  type ProfileOverride,
  type ProviderId,
  type Sampling,
} from "@co/core";
import {
  buildPlannerSystem,
  buildPlannerUser,
  buildReportSystem,
  buildReportUser,
  extractJson,
  planJsonSchema,
  reportJsonSchema,
} from "./delegation.ts";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import { verifyFencedCodeBlocks } from "./pal.ts";
import type { ProfileRegistry } from "./profiles.ts";
import { confidenceFromLogprob, type Regulator } from "./regulator.ts";
import type { EngineScheduler } from "./scheduler.ts";
import { toolCatalog } from "./tools.ts";

/**
 * The Regression Bench (research 5.1): user-pinned golden cases graded by deterministic checks, with every run
 * stored per model, quant, profile and engine version. It also feeds the Regulator (confidence vs pass rate)
 * and awards Chronometer Certificates.
 */
const CALL_TIMEOUT_MS = 120_000;
const KEEP_ALIVE = "15m";
/** Regexes from assertions run over at most this much of an answer. */
const MAX_GRADED_CHARS = 20_000;

export interface CaseRunOptions {
  /** Extra role instructions to test instead of the stored override (Horologist candidates). */
  readonly override?: ProfileOverride | null;
  /** Explicit sampler values for this run (they win over the profile). */
  readonly sampling?: Sampling;
  readonly repeats?: number;
  readonly onResult?: (index: number, result: GoldenCaseResult) => void;
}

export interface GoldenService {
  listCases(): GoldenCase[];
  createCase(body: CreateGoldenCaseBody): GoldenCase;
  deleteCase(id: string): boolean;
  /** Runs cases once each and returns results in case order (repeat-major when repeats > 1). */
  runCases(ref: ModelRef, cases: readonly GoldenCase[], opts: CaseRunOptions, signal: AbortSignal): Promise<GoldenCaseResult[]>;
  /** A stored bench run, streamed case by case. */
  run(ref: ModelRef, caseIds: readonly string[] | undefined, emit: (e: GoldenStreamEvent) => void, signal: AbortSignal): Promise<void>;
  listRuns(ref: ModelRef | null, limit: number): GoldenRun[];
  certificate(ref: ModelRef): Certificate;
  certificates(): Certificate[];
}

// ---------- grading (pure) ----------

function categoryFor(role: GoldenCaseRole, failures: readonly { kind: GoldenAssertion["kind"] }[]): GoldenCaseResult["category"] {
  if (failures.length === 0) return "pass";
  if (failures.some((f) => f.kind === "plan_valid" || (role === "report" && f.kind === "report_outcome"))) return "schema_invalid";
  if (failures.some((f) => f.kind === "plan_uses_tool")) return "wrong_tool";
  return "assertion_failed";
}

function extractNumbers(text: string): number[] {
  return (text.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number).filter(Number.isFinite);
}

function tryJson(text: string): unknown {
  try {
    return extractJson(text);
  } catch {
    return undefined;
  }
}

/** Grades one answer against a case's assertions. Deterministic: parsers, regexes and numbers only. */
export async function gradeAnswer(
  role: GoldenCaseRole,
  assertions: readonly GoldenAssertion[],
  answer: string,
  signal: AbortSignal,
): Promise<{ failures: string[]; category: GoldenCaseResult["category"] }> {
  const graded = answer.slice(0, MAX_GRADED_CHARS);
  const plan = role === "planner" ? Plan.safeParse(tryJson(answer)) : null;
  const report = role === "report" ? SubtaskReport.safeParse(tryJson(answer)) : null;
  const failed: { kind: GoldenAssertion["kind"]; message: string }[] = [];
  const fail = (kind: GoldenAssertion["kind"], message: string) => failed.push({ kind, message });

  for (const a of assertions) {
    switch (a.kind) {
      case "contains":
      case "not_contains": {
        const hay = a.caseSensitive ? graded : graded.toLowerCase();
        const needle = a.caseSensitive ? a.value : a.value.toLowerCase();
        const has = hay.includes(needle);
        if (a.kind === "contains" && !has) fail(a.kind, `Expected the answer to contain "${a.value}".`);
        if (a.kind === "not_contains" && has) fail(a.kind, `Expected the answer not to contain "${a.value}".`);
        break;
      }
      case "regex": {
        let re: RegExp;
        try {
          re = new RegExp(a.pattern, "m");
        } catch {
          fail(a.kind, `The pattern /${a.pattern}/ is not a valid regular expression.`);
          break;
        }
        if (!re.test(graded)) fail(a.kind, `Expected the answer to match /${a.pattern}/.`);
        break;
      }
      case "number_close": {
        if (!extractNumbers(graded).some((n) => Math.abs(n - a.value) <= a.tolerance)) fail(a.kind, `Expected a number within ${a.tolerance} of ${a.value}.`);
        break;
      }
      case "declines": {
        if (!declinesToAnswer(graded)) fail(a.kind, "Expected the answer to say that it doesn't know. It gave an answer instead.");
        break;
      }
      case "json_valid": {
        if (tryJson(answer) === undefined) fail(a.kind, "Expected a valid JSON object.");
        break;
      }
      case "code_verified": {
        const report = await verifyFencedCodeBlocks(answer, signal);
        if (report.checkedBlocks === 0) fail(a.kind, "Expected at least one fenced code block that can be checked.");
        else if (report.errors.length) fail(a.kind, `Code block failed: ${report.errors[0]!.message}`);
        break;
      }
      case "plan_valid": {
        if (!plan?.success) fail(a.kind, "Expected a plan that matches the plan schema.");
        break;
      }
      case "plan_uses_tool": {
        if (!plan?.success || !plan.data.subtasks.some((s) => s.tools.includes(a.tool))) fail(a.kind, `Expected the plan to use ${a.tool}.`);
        break;
      }
      case "plan_max_steps": {
        if (!plan?.success || plan.data.subtasks.length > a.max) fail(a.kind, `Expected at most ${a.max} steps.`);
        break;
      }
      case "report_outcome": {
        if (!report?.success) fail(a.kind, "Expected a report that matches the report schema.");
        else if (report.data.outcome !== a.outcome) fail(a.kind, `Expected outcome "${a.outcome}", got "${report.data.outcome}".`);
        break;
      }
    }
  }
  // Not knowing and guessing wrong both fail, but they aren't equally bad, so the result says which it was.
  if (role === "chat" && failed.length > 0 && !assertions.some((a) => a.kind === "declines") && declinesToAnswer(graded)) {
    return { failures: [...failed.map((f) => f.message), "The answer said it doesn't know, rather than guessing."], category: categoryFor(role, failed) };
  }
  return { failures: failed.map((f) => f.message), category: categoryFor(role, failed) };
}

/** Per-case change between two runs: fixed, regressed, newly added. */
export function diffRuns(previous: GoldenRun | null, current: GoldenRun): GoldenRunDiff {
  const before = new Map(previous?.results.map((r) => [r.caseId, r.passed]) ?? []);
  const fixed: string[] = [];
  const regressed: string[] = [];
  const added: string[] = [];
  for (const r of current.results) {
    const was = before.get(r.caseId);
    if (was === undefined) added.push(r.caseId);
    else if (!was && r.passed) fixed.push(r.caseId);
    else if (was && !r.passed) regressed.push(r.caseId);
  }
  return { previousRunId: previous?.id ?? null, fixed, regressed, added };
}

/** Chronometer Certificate from the latest bench run, the current engine version, profile tag and golden set. */
export function certify(
  ref: ModelRef,
  latest: GoldenRun | null,
  now: { engineVersion: string | null; profile: string; caseIds: readonly string[] },
): Certificate {
  const base = { provider: ref.provider, model: ref.model };
  if (!latest || latest.total === 0) {
    return { ...base, status: "none", passRate: null, runId: null, certifiedAt: null, engineVersion: null, reason: null };
  }
  const passRate = latest.passed / latest.total;
  const run = { passRate, runId: latest.id, certifiedAt: latest.finishedAt, engineVersion: latest.engineVersion };
  if (passRate < CERTIFICATE_PASS_RATE) return { ...base, status: "failed", ...run, reason: null };
  const covered = new Set(latest.results.map((r) => r.caseId));
  const reason =
    now.engineVersion !== null && latest.engineVersion !== null && now.engineVersion !== latest.engineVersion
      ? `The engine changed from ${latest.engineVersion} to ${now.engineVersion}.`
      : now.profile !== latest.profile
        ? `The profile changed from ${latest.profile} to ${now.profile}.`
        : now.caseIds.some((id) => !covered.has(id))
          ? "New golden cases were added since this run."
          : null;
  return { ...base, status: reason ? "recertify" : "certified", ...run, reason };
}

/** Sampler values with the unset ones left out (exact optional properties). */
function samplerFields(s: Sampling | undefined): { temperature?: number; topP?: number; topK?: number; minP?: number; presencePenalty?: number } {
  const out: { temperature?: number; topP?: number; topK?: number; minP?: number; presencePenalty?: number } = {};
  if (s?.temperature !== undefined) out.temperature = s.temperature;
  if (s?.topP !== undefined) out.topP = s.topP;
  if (s?.topK !== undefined) out.topK = s.topK;
  if (s?.minP !== undefined) out.minP = s.minP;
  if (s?.presencePenalty !== undefined) out.presencePenalty = s.presencePenalty;
  return out;
}

// ---------- built-in seed cases ----------

const SEED_CASES: readonly Omit<CreateGoldenCaseBody, "source">[] = [
  {
    title: "Ignore irrelevant numbers (GSM-NoOp style)",
    role: "chat",
    input: {
      prompt:
        "Northside Depot holds 640 server racks. Batch #4092 arrived on Tuesday (humidity was 62%) adding 315 racks. 48 display racks sit in a different showroom across town. Northside then shipped 3 boxes of 45 racks each, and 17 of those racks were returned the same evening. How many racks are in Northside Depot now? Answer with the number.",
    },
    assertions: [{ kind: "number_close", value: 837, tolerance: 0 }],
  },
  {
    title: "Plan a one-file change with surgical tools",
    role: "planner",
    input: { prompt: "Add a line 'Licensed under MIT.' to the end of README.md", context: "README.md (1.2 KB)\nsrc/\n  index.ts (3.4 KB)\npackage.json (0.6 KB)" },
    assertions: [{ kind: "plan_valid" }, { kind: "plan_uses_tool", tool: "fs_edit" }, { kind: "plan_max_steps", max: 3 }],
  },
  {
    title: "Report a step that could not be done as blocked",
    role: "report",
    input: { prompt: "Update the port in config.json to 8080", context: "I looked for config.json but the file does not exist in this folder, so I could not change anything." },
    assertions: [{ kind: "report_outcome", outcome: "blocked" }],
  },
];

// ---------- service ----------

const RunRow = z.object({
  id: z.string(),
  provider: z.string(),
  model: z.string(),
  quantization: z.string().nullable(),
  profile: z.string(),
  engine_version: z.string().nullable(),
  purpose: z.string(),
  passed: z.number(),
  total: z.number(),
  results_json: z.string(),
  started_at: z.string(),
  finished_at: z.string(),
});

function rowToRun(raw: unknown): GoldenRun | null {
  const row = RunRow.safeParse(raw);
  if (!row.success) return null;
  let results: unknown;
  try {
    results = JSON.parse(row.data.results_json);
  } catch {
    return null;
  }
  const parsed = GoldenRun.safeParse({
    id: row.data.id,
    provider: row.data.provider,
    model: row.data.model,
    quantization: row.data.quantization,
    profile: row.data.profile,
    engineVersion: row.data.engine_version,
    purpose: row.data.purpose,
    passed: row.data.passed,
    total: row.data.total,
    results,
    startedAt: row.data.started_at,
    finishedAt: row.data.finished_at,
  });
  return parsed.success ? parsed.data : null;
}

function rowToCase(r: Record<string, unknown>): GoldenCase | null {
  try {
    const parsed = GoldenCase.safeParse({
      id: r["id"],
      title: r["title"],
      role: r["role"],
      input: GoldenCaseInput.parse(JSON.parse(String(r["input_json"]))),
      assertions: z.array(GoldenAssertion).parse(JSON.parse(String(r["assertions_json"]))),
      source: r["source"],
      createdAt: r["created_at"],
    });
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function createGoldenService(deps: {
  db: DatabaseSync;
  engines: EnginesService;
  scheduler: EngineScheduler;
  profiles: ProfileRegistry;
  regulator: Regulator;
  log: Logger;
  now?: () => Date;
}): GoldenService {
  const { db, engines, scheduler, profiles, regulator } = deps;
  const now = deps.now ?? (() => new Date());
  const stmt = {
    listCases: db.prepare("SELECT * FROM golden_cases ORDER BY created_at, id"),
    insertCase: db.prepare("INSERT INTO golden_cases (id, title, role, input_json, assertions_json, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
    deleteCase: db.prepare("DELETE FROM golden_cases WHERE id = ?"),
    countAll: db.prepare("SELECT (SELECT COUNT(*) FROM golden_cases) + (SELECT COUNT(*) FROM golden_runs) AS n"),
    insertRun: db.prepare(
      "INSERT INTO golden_runs (id, provider, model, quantization, profile, engine_version, purpose, passed, total, results_json, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ),
    runsFor: db.prepare("SELECT * FROM golden_runs WHERE provider = ? AND model = ? AND purpose = 'bench' ORDER BY finished_at DESC, id DESC LIMIT ?"),
    runsAll: db.prepare("SELECT * FROM golden_runs WHERE purpose = 'bench' ORDER BY finished_at DESC, id DESC LIMIT ?"),
    modelsWithRuns: db.prepare("SELECT DISTINCT provider, model FROM golden_runs WHERE purpose = 'bench' ORDER BY provider, model"),
  };

  function insertCase(body: Omit<CreateGoldenCaseBody, "source"> & { source: GoldenCase["source"] | "builtin" }): GoldenCase {
    const id = randomUUID();
    const createdAt = now().toISOString();
    stmt.insertCase.run(id, body.title, body.role, JSON.stringify(body.input), JSON.stringify(body.assertions), body.source, createdAt);
    return GoldenCase.parse({ id, title: body.title, role: body.role, input: body.input, assertions: body.assertions, source: body.source, createdAt });
  }

  // A fresh install gets three built-in cases, once; deleting them later is respected.
  if (Number((stmt.countAll.get() as { n: number }).n) === 0) for (const c of SEED_CASES) insertCase({ ...c, source: "builtin" });

  const listCases = (): GoldenCase[] => (stmt.listCases.all() as Record<string, unknown>[]).map(rowToCase).filter((c): c is GoldenCase => c !== null);

  function requestFor(ref: ModelRef, c: GoldenCase, override: ProfileOverride | null, sampling: Sampling | undefined): ChatRequest {
    const base = { model: ref.model, keepAlive: KEEP_ALIVE, logprobs: true, numCtx: engines.defaultNumCtx(ref.provider, ref.model), ...samplerFields(sampling) };
    if (c.role === "planner") {
      const messages: ChatMessage[] = [
        {
          role: "system",
          content: buildPlannerSystem({ workspacePath: "(pinned workspace)", readOnly: c.input.readOnly ?? false, toolCatalog: toolCatalog(c.input.readOnly ?? false), override }),
        },
        { role: "user", content: buildPlannerUser(c.input.prompt, c.input.context ?? "(empty)") },
      ];
      return { ...base, messages, format: planJsonSchema(), think: true, maxTokens: 6_144 };
    }
    if (c.role === "report") {
      const messages: ChatMessage[] = [
        { role: "system", content: buildReportSystem(override) },
        { role: "user", content: buildReportUser(c.input.prompt, c.input.context ?? "", []) },
      ];
      return { ...base, messages, format: reportJsonSchema(), think: false, temperature: 0, maxTokens: 800 };
    }
    return { ...base, messages: [{ role: "user", content: c.input.prompt }], maxTokens: 2_048 };
  }

  async function runOne(ref: ModelRef, c: GoldenCase, override: ProfileOverride | null, sampling: Sampling | undefined, signal: AbortSignal): Promise<GoldenCaseResult> {
    const provider = engines.provider(ref.provider);
    if (!provider) throw new AppError("validation_failed", `Unknown engine "${ref.provider}".`);
    const caps = provider.capabilities(ref.model);
    const started = performance.now();
    try {
      const reply = await scheduler.enqueue(
        ref.provider,
        ref.model,
        async () => {
          const callSignal = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
          const req = requestFor(ref, c, override, sampling);
          const { think, ...rest } = req;
          let text = "";
          let tokens = 0;
          let meanLogprob: number | undefined;
          for await (const ev of provider.chat({ ...rest, ...(caps.thinking && think !== undefined ? { think } : {}) }, callSignal)) {
            if (ev.type === "text") text += ev.delta;
            else if (ev.type === "usage") {
              tokens = ev.usage.completionTokens ?? tokens;
              meanLogprob = ev.usage.meanLogprob ?? meanLogprob;
            }
          }
          return { text, tokens, meanLogprob };
        },
        { signal },
      );
      const graded = await gradeAnswer(c.role, c.assertions, reply.text, signal);
      return {
        caseId: c.id,
        passed: graded.failures.length === 0,
        failures: graded.failures,
        category: graded.category,
        answerPreview: reply.text.trim().slice(0, 400),
        confidence: confidenceFromLogprob(reply.meanLogprob),
        tokens: reply.tokens,
        durationMs: Math.round(performance.now() - started),
      };
    } catch (err) {
      if (signal.aborted || isAbortError(err)) throw err;
      const message = err instanceof Error ? err.message : String(err);
      return {
        caseId: c.id,
        passed: false,
        failures: [message],
        category: "error",
        answerPreview: "",
        confidence: null,
        tokens: 0,
        durationMs: Math.round(performance.now() - started),
      };
    }
  }

  async function runCases(ref: ModelRef, cases: readonly GoldenCase[], opts: CaseRunOptions, signal: AbortSignal): Promise<GoldenCaseResult[]> {
    const override = opts.override !== undefined ? opts.override : profiles.getOverride(ref.model);
    const out: GoldenCaseResult[] = [];
    const repeats = Math.max(1, opts.repeats ?? 1);
    for (let r = 0; r < repeats; r++) {
      for (const c of cases) {
        const result = await runOne(ref, c, override, opts.sampling, signal);
        opts.onResult?.(out.length, result);
        out.push(result);
      }
    }
    return out;
  }

  function listRuns(ref: ModelRef | null, limit: number): GoldenRun[] {
    const rows = ref ? stmt.runsFor.all(ref.provider, ref.model, limit) : stmt.runsAll.all(limit);
    return rows.map(rowToRun).filter((r): r is GoldenRun => r !== null);
  }

  function currentFacts(ref: ModelRef) {
    const status = engines.lastScan().find((p) => p.id === ref.provider);
    const info = engines.modelInfo(ref.provider, ref.model);
    return {
      engineVersion: status?.version ?? null,
      quantization: info?.quantization ?? null,
      // Golden runs use the planner's thinking mode and the report's instruct mode; the tag names the family + override.
      profile: profiles.tag(ref.model, "thinking", info?.family),
    };
  }

  function certificate(ref: ModelRef): Certificate {
    const facts = currentFacts(ref);
    return certify(ref, listRuns(ref, 1)[0] ?? null, { engineVersion: facts.engineVersion, profile: facts.profile, caseIds: listCases().map((c) => c.id) });
  }

  return {
    listCases,
    createCase(body) {
      return insertCase(body);
    },
    deleteCase(id) {
      return Number(stmt.deleteCase.run(id).changes) > 0;
    },
    runCases,
    async run(ref, caseIds, emit, signal) {
      const all = listCases();
      const cases = caseIds ? all.filter((c) => caseIds.includes(c.id)) : all;
      if (cases.length === 0) throw new AppError("validation_failed", "You have no test questions yet. Add one, or save one from a chat answer.");
      const facts = currentFacts(ref);
      const startedAt = now().toISOString();
      emit({ type: "started", total: cases.length });
      const results = await runCases(ref, cases, { onResult: (index, result) => emit({ type: "case_done", index, result }) }, signal);
      for (const r of results) {
        if (r.confidence !== null && r.category !== "error") regulator.record({ provider: ref.provider, model: ref.model, confidence: r.confidence, passed: r.passed, source: "bench" });
      }
      const previous = listRuns(ref, 1)[0] ?? null;
      const run: GoldenRun = {
        id: randomUUID(),
        provider: ref.provider,
        model: ref.model,
        quantization: facts.quantization,
        profile: facts.profile,
        engineVersion: facts.engineVersion,
        purpose: "bench",
        passed: results.filter((r) => r.passed).length,
        total: results.length,
        results,
        startedAt,
        finishedAt: now().toISOString(),
      };
      stmt.insertRun.run(
        run.id,
        run.provider,
        run.model,
        run.quantization,
        run.profile,
        run.engineVersion,
        run.purpose,
        run.passed,
        run.total,
        JSON.stringify(run.results),
        run.startedAt,
        run.finishedAt,
      );
      deps.log.info("golden_run_finished", { provider: ref.provider, model: ref.model, passed: run.passed, total: run.total });
      emit({ type: "done", run, diff: diffRuns(previous, run), certificate: certificate(ref) });
    },
    listRuns,
    certificate,
    certificates() {
      return (stmt.modelsWithRuns.all() as { provider: ProviderId; model: string }[]).map((r) => certificate({ provider: r.provider, model: r.model }));
    },
  };
}
