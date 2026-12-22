import { describe, expect, it } from "vitest";
import { seededRandom, signTestP } from "@co/core";
import type { GoldenCase, GoldenCaseResult, GoldenRun, GoldenStreamEvent, HorologistStreamEvent } from "@co/core";
import { certify, diffRuns, gradeAnswer } from "../src/golden.ts";
import { casesNeeded, compareCandidate, splitCases, thresholdFor } from "../src/horologist.ts";
import { summarizeCalibration } from "../src/regulator.ts";
import { bootApp, fakeOllama, getJson, ndjson, postJson, readSse, type FakeRoute } from "./harness.ts";

interface ChatBody {
  model: string;
  format?: { properties?: Record<string, unknown> };
  messages: { role: string; content: string }[];
  options?: Record<string, number>;
  logprobs?: boolean;
}

const text = (content: string) => [{ message: { content } }, { done: true, eval_count: 5 }];
const isPlanner = (b: ChatBody) => b.format?.properties !== undefined && "subtasks" in b.format.properties;
const isReport = (b: ChatBody) => b.format?.properties !== undefined && "outcome" in b.format.properties;
const isProposal = (b: ChatBody) => b.format?.properties !== undefined && "instructions" in b.format.properties;

const GOOD_PLAN = { reasoning: "r", subtasks: [{ goal: "Append the line to README.md", tools: ["fs_edit"], check: { kind: "file_contains", path: "README.md", needle: "MIT" } }] };

function engine(opts: { chatAnswer: () => string; reportOutcome?: (b: ChatBody) => "completed" | "blocked"; proposal?: string }, seen: ChatBody[] = []): FakeRoute {
  return fakeOllama({
    models: [{ name: "qwen3:8b" }],
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as ChatBody;
      seen.push(body);
      res.writeHead(200);
      if (isProposal(body)) return void res.end(ndjson(text(JSON.stringify({ rationale: "Say blocked when nothing changed.", instructions: opts.proposal ?? "x" }))));
      if (isPlanner(body)) return void res.end(ndjson(text(JSON.stringify(GOOD_PLAN))));
      if (isReport(body)) {
        const outcome = opts.reportOutcome?.(body) ?? "blocked";
        return void res.end(ndjson(text(JSON.stringify({ reasoning: "r", outcome, summary: "s" }))));
      }
      res.end(ndjson(text(opts.chatAnswer())));
    },
  });
}

const RUN = { provider: "ollama", model: "qwen3:8b" } as const;

describe("Regression Bench over HTTP", () => {
  it("seeds three built-in cases, stores a graded run, and diffs the next run against it", async () => {
    let answer = "The depot now holds 837 racks.";
    const seen: ChatBody[] = [];
    const { app } = await bootApp({ ollama: engine({ chatAnswer: () => answer }, seen) });

    const { cases } = await getJson<{ cases: GoldenCase[] }>(app, "/api/golden/cases");
    expect(cases.map((c) => c.role).sort()).toEqual(["chat", "planner", "report"]);
    expect(cases.every((c) => c.source === "builtin")).toBe(true);

    const first = await readSse<GoldenStreamEvent>(await postJson(app, "/api/golden/run", RUN));
    const done1 = first.find((e) => e.type === "done");
    expect(done1?.type === "done" && [done1.run.passed, done1.run.total]).toEqual([3, 3]);
    expect(done1?.type === "done" && done1.certificate.status).toBe("certified");
    expect(done1?.type === "done" && done1.run.profile).toBe("qwen3/thinking@1");

    // The Movement Profile reached the engine: Qwen3 card values, min_p 0, and logprobs asked for.
    const chatCall = seen.find((b) => !b.format);
    expect(chatCall?.options).toMatchObject({ top_k: 20, min_p: 0 });
    expect(chatCall?.logprobs).toBe(true);

    answer = "About 789.";
    const second = await readSse<GoldenStreamEvent>(await postJson(app, "/api/golden/run", RUN));
    const done2 = second.find((e) => e.type === "done");
    const chatCase = cases.find((c) => c.role === "chat")!;
    expect(done2?.type === "done" && done2.diff).toEqual({ previousRunId: done1?.type === "done" ? done1.run.id : null, fixed: [], regressed: [chatCase.id], added: [] });
    expect(done2?.type === "done" && done2.certificate.status).toBe("failed");

    const { runs } = await getJson<{ runs: GoldenRun[] }>(app, "/api/golden/runs?provider=ollama&model=qwen3%3A8b");
    expect(runs).toHaveLength(2);
  });

  it("refuses to run with no cases", async () => {
    const { app } = await bootApp({ ollama: engine({ chatAnswer: () => "x" }) });
    for (const c of (await getJson<{ cases: GoldenCase[] }>(app, "/api/golden/cases")).cases) {
      expect((await fetch(`${app.url}/api/golden/cases/${c.id}`, { method: "DELETE" })).status).toBe(204);
    }
    const events = await readSse<GoldenStreamEvent>(await postJson(app, "/api/golden/run", RUN));
    expect(events).toEqual([{ type: "error", code: "validation_failed", message: expect.stringMatching(/no test questions yet/) }]);
  });
});

describe("Horologist", () => {
  it("keeps an instruction edit only when the paired results clear the sign test, and accepting it changes the prompt", async () => {
    const MARKER = "If nothing could be changed, the outcome is blocked.";
    const seen: ChatBody[] = [];
    const { app } = await bootApp({
      ollama: engine(
        { chatAnswer: () => "837", proposal: MARKER, reportOutcome: (b) => (b.messages[0]?.content.includes(MARKER) ? "blocked" : "completed") },
        seen,
      ),
    });
    const tune = async () => readSse<HorologistStreamEvent>(await postJson(app, "/api/horologist/run", { ...RUN, role: "report", budget: 1, repeats: 2 }));
    // One case, however often repeated, can't show a gain: say so instead of calling repeats evidence.
    const tooFew = await tune();
    expect(tooFew.at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("needs at least 8 cases") });
    expect(tooFew.some((e) => e.type === "candidate")).toBe(false);

    const { cases } = await getJson<{ cases: GoldenCase[] }>(app, "/api/golden/cases");
    const report = cases.find((c) => c.role === "report")!;
    for (let i = 0; i < 7; i++) {
      const { id: _id, source: _source, createdAt: _createdAt, ...copy } = report;
      expect((await postJson(app, "/api/golden/cases", { ...copy, title: `Report ${i}` })).status).toBe(201);
    }
    const events = await tune();
    expect(events.find((e) => e.type === "baseline")).toMatchObject({ passRate: 0, buckets: { schema_invalid: 8 } }); // 4 cases × 2
    expect(events.find((e) => e.type === "confirmed")).toEqual({ type: "confirmed", ok: true, wins: 4, losses: 0, cases: 4 });
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.best).toMatchObject({ wins: 4, losses: 0, significant: true, candidatePassRate: 1 });

    const best = done?.type === "done" ? done.best! : null;
    const accepted = await postJson(app, "/api/horologist/accept", { model: RUN.model, proposal: best!.proposal });
    expect(accepted.status).toBe(200);
    const after = await readSse<GoldenStreamEvent>(await postJson(app, "/api/golden/run", RUN));
    const finished = after.find((e) => e.type === "done");
    expect(finished?.type === "done" && finished.run.profile).toBe("qwen3/thinking@1+u1");
    expect(finished?.type === "done" && finished.run.passed).toBe(10);
  });

  it("reports nothing to fix when the baseline already passes", async () => {
    const { app } = await bootApp({ ollama: engine({ chatAnswer: () => "837" }) });
    const events = await readSse<HorologistStreamEvent>(await postJson(app, "/api/horologist/run", { ...RUN, role: "report", budget: 2, repeats: 1 }));
    expect(events.at(-1)).toEqual({ type: "done", best: null });
    expect(events.some((e) => e.type === "candidate")).toBe(false);
  });

  it("refuses the worker role, which has no golden cases", async () => {
    const { app } = await bootApp({ ollama: engine({ chatAnswer: () => "837" }) });
    const events = await readSse<HorologistStreamEvent>(await postJson(app, "/api/horologist/run", { ...RUN, role: "worker" }));
    expect(events[0]).toMatchObject({ type: "error", code: "validation_failed" });
  });
});

describe("graders", () => {
  const signal = new AbortController().signal;
  it("number_close honours the tolerance edge exactly", async () => {
    const a = [{ kind: "number_close" as const, value: 10, tolerance: 0.5 }];
    expect((await gradeAnswer("chat", a, "It is 10.5", signal)).failures).toEqual([]);
    expect((await gradeAnswer("chat", a, "It is 10.51", signal)).failures).toHaveLength(1);
    expect((await gradeAnswer("chat", a, "It is 1,000", signal)).failures).toHaveLength(1);
  });

  it("contains is case-insensitive unless asked, not_contains and regex work", async () => {
    expect((await gradeAnswer("chat", [{ kind: "contains", value: "PARIS" }], "paris", signal)).failures).toEqual([]);
    expect((await gradeAnswer("chat", [{ kind: "contains", value: "PARIS", caseSensitive: true }], "paris", signal)).failures).toHaveLength(1);
    expect((await gradeAnswer("chat", [{ kind: "not_contains", value: "sorry" }], "Sorry, no", signal)).failures).toHaveLength(1);
    expect((await gradeAnswer("chat", [{ kind: "regex", pattern: "^\\d{3}$" }], "abc\n837", signal)).failures).toEqual([]);
    expect((await gradeAnswer("chat", [{ kind: "regex", pattern: "(" }], "x", signal)).failures[0]).toMatch(/not a valid regular expression/);
  });

  it("classifies plan failures for the error taxonomy", async () => {
    const plan = JSON.stringify(GOOD_PLAN);
    expect(await gradeAnswer("planner", [{ kind: "plan_valid" }, { kind: "plan_uses_tool", tool: "fs_edit" }], plan, signal)).toEqual({ failures: [], category: "pass" });
    expect((await gradeAnswer("planner", [{ kind: "plan_uses_tool", tool: "fs_write" }], plan, signal)).category).toBe("wrong_tool");
    expect((await gradeAnswer("planner", [{ kind: "plan_valid" }], "not json", signal)).category).toBe("schema_invalid");
    expect((await gradeAnswer("planner", [{ kind: "plan_max_steps", max: 0 + 1 }], plan, signal)).failures).toEqual([]);
  });
});

describe("certificates, diffs, calibration and the sign test", () => {
  const run = (over: Partial<GoldenRun>): GoldenRun => ({
    id: "00000000-0000-4000-8000-000000000001",
    provider: "ollama",
    model: "m",
    quantization: null,
    profile: "qwen3/thinking@1",
    engineVersion: "0.40.1",
    purpose: "bench",
    passed: 5,
    total: 5,
    results: [{ caseId: "a", passed: true, failures: [], category: "pass", answerPreview: "", confidence: null, tokens: 1, durationMs: 1 }],
    startedAt: "t",
    finishedAt: "t",
    ...over,
  });
  const ref = { provider: "ollama" as const, model: "m" };
  const now = { engineVersion: "0.40.1", profile: "qwen3/thinking@1", caseIds: ["a"] };

  it("certifies at 80% and asks to recertify after an engine, profile or golden-set change", () => {
    expect(certify(ref, null, now).status).toBe("none");
    expect(certify(ref, run({ passed: 4, total: 5 }), now).status).toBe("certified");
    expect(certify(ref, run({ passed: 3, total: 5 }), now).status).toBe("failed");
    expect(certify(ref, run({}), { ...now, engineVersion: "0.41.0" })).toMatchObject({ status: "recertify", reason: expect.stringMatching(/0\.40\.1 to 0\.41\.0/) });
    expect(certify(ref, run({}), { ...now, profile: "qwen3/thinking@1+u1" }).status).toBe("recertify");
    expect(certify(ref, run({}), { ...now, caseIds: ["a", "b"] }).status).toBe("recertify");
  });

  it("diffRuns sorts cases into fixed, regressed and added", () => {
    const r = (caseId: string, passed: boolean): GoldenCaseResult => ({ caseId, passed, failures: [], category: passed ? "pass" : "assertion_failed", answerPreview: "", confidence: null, tokens: 0, durationMs: 0 });
    const prev = run({ results: [r("a", false), r("b", true), r("c", true)] });
    const cur = run({ id: "00000000-0000-4000-8000-000000000002", results: [r("a", true), r("b", false), r("c", true), r("d", true)] });
    expect(diffRuns(prev, cur)).toEqual({ previousRunId: prev.id, fixed: ["a"], regressed: ["b"], added: ["d"] });
  });

  it("sets an escalation threshold only from enough informative samples", () => {
    const s = (confidence: number, passed: boolean) => ({ confidence, passed });
    expect(summarizeCalibration("ollama", "m", [s(0.9, true), s(0.2, false)]).escalationThreshold).toBeNull();
    const informative = [s(0.9, true), s(0.8, true), s(0.85, true), s(0.95, true), s(0.9, true), s(0.9, true), s(0.3, false), s(0.5, false)];
    const stats = summarizeCalibration("ollama", "m", informative);
    expect(stats.escalationThreshold).toBeCloseTo((5.3 / 6 + 0.4) / 2, 10);
    expect(stats.passRate).toBe(0.75);
    // Failing work that sounds as sure as passing work gives no usable threshold.
    const flat = [...informative.slice(0, 6), s(0.95, false), s(0.99, false)];
    expect(summarizeCalibration("ollama", "m", flat).escalationThreshold).toBeNull();
  });

  it("signTestP matches the binomial tail and compareCandidate pairs by case", () => {
    expect(signTestP(0, 0)).toBe(1);
    expect(signTestP(3, 0)).toBe(0.125);
    expect(signTestP(4, 0)).toBe(0.0625);
    expect(signTestP(4, 1)).toBeCloseTo(6 / 32, 10);
    const r = (caseId: string, passed: boolean): GoldenCaseResult => ({ caseId, passed, failures: [], category: passed ? "pass" : "assertion_failed", answerPreview: "", confidence: null, tokens: 0, durationMs: 0 });
    const proposal = { role: "report" as const, instructions: "x", rationale: "y" };
    const c = compareCandidate([r("a", false), r("b", true), r("c", false)], [r("a", true), r("b", false), r("c", true)], proposal);
    expect(c).toMatchObject({ wins: 2, losses: 1, significant: false });
  });
});

describe("the optimiser doesn't accept luck", () => {
  const result = (caseId: string, passed: boolean): GoldenCaseResult => ({ caseId, passed, failures: [], category: passed ? "pass" : "assertion_failed", answerPreview: "", confidence: null, tokens: 1, durationMs: 1 });
  const proposal = { role: "report" as const, instructions: "x", rationale: "y" };

  it("counts a case once, however many repeats it has", () => {
    const base = [result("a", false), result("b", true), result("a", false), result("b", true), result("a", false), result("b", false)];
    const next = [result("a", true), result("b", true), result("a", true), result("b", false), result("a", true), result("b", false)];
    expect(compareCandidate(base, next, proposal)).toMatchObject({ wins: 1, losses: 1, significant: false });
  });

  it("splits the threshold between tries and keeps the confirming cases apart", () => {
    expect(thresholdFor(4)).toBe(0.025);
    expect([casesNeeded(1), casesNeeded(6), casesNeeded(12)]).toEqual([8, 10, 11]);
    const all = Array.from({ length: 12 }, (_, i) => i);
    const { choose, confirm } = splitCases(all);
    expect(confirm).toHaveLength(4);
    expect([...choose, ...confirm].sort((x, y) => x - y)).toEqual(all);
  });

  it("rarely accepts one of 12 changes that do nothing (it used to in about 3 runs of 10)", () => {
    const random = seededRandom(7);
    const RUNS = 400;
    let accepted = 0;
    for (let run = 0; run < RUNS; run++) {
      const cases = Array.from({ length: 15 }, (_, i) => ({ id: String(i), p: random() }));
      const { choose, confirm } = splitCases(cases);
      const answer = (cs: typeof cases) => [0, 1, 2].flatMap(() => cs.map((c) => result(c.id, random() < c.p)));
      const base = answer(choose);
      const winner = Array.from({ length: 12 }, () => compareCandidate(base, answer(choose), proposal, thresholdFor(12))).find((c) => c.significant);
      if (winner && compareCandidate(answer(confirm), answer(confirm), proposal).significant) accepted++;
    }
    expect(accepted / RUNS).toBeLessThan(0.02);
  });
});
