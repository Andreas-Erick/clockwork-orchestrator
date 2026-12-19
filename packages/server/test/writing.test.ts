import { describe, expect, it } from "vitest";
import type { CompareStreamEvent, Conversation, NextPairReply, PreferenceReveal, ProviderStatus, WritingCase, WritingStreamEvent, WritingSummary } from "@co/core";
import { factVerdicts, uninformativeChecks, bannedPhraseVerdicts, judgePrompt, judgeVerdicts, pickJudge, scoreOf, userPrompt } from "../src/writing-bench.ts";
import { bootApp, fakeOllama, getJson, ndjson, postJson, readSse } from "./harness.ts";

const scan = (models: { id: string; sizeBytes: number; isEmbeddingOnly?: boolean }[]): ProviderStatus[] =>
  [{ id: "ollama", label: "Ollama", baseUrl: "http://x", reachable: true, models, canPull: true, canStart: false }] as ProviderStatus[];

describe("writing bench grading (pure)", () => {
  it("checks banned phrases by code, case-insensitively, including inflections", () => {
    expect(bannedPhraseVerdicts("We Leveraged the data.", ["leverage", "ASAP"])).toEqual([
      { criterion: 'Doesn\'t use "leverage"', met: false, reason: 'Uses "leverage".', by: "rule" },
      { criterion: 'Doesn\'t use "ASAP"', met: true, reason: "Not used.", by: "rule" },
    ]);
  });

  it("maps numbered judge verdicts onto the checklist, and an item the judge skipped counts as not met", () => {
    const v = judgeVerdicts(["A", "B", "C"], { verdicts: [{ item: 1, met: true, reason: "ok" }, { item: 3, met: true, reason: "" }, { item: 9, met: true, reason: "x" }] });
    expect(v.map((x) => [x.criterion, x.met, x.reason])).toEqual([
      ["A", true, "ok"],
      ["B", false, "The judge gave no verdict for this item."],
      ["C", true, "Met."],
    ]);
    expect(scoreOf(v)).toBeCloseTo(2 / 3);
    expect(scoreOf([])).toBeNull();
  });

  it("picks the largest other model as judge, and falls back to self-judging only when nothing else is installed", () => {
    const candidate = { provider: "ollama" as const, model: "small:1b" };
    expect(pickJudge(scan([{ id: "small:1b", sizeBytes: 1e9 }, { id: "mid:8b", sizeBytes: 5e9 }, { id: "big:27b", sizeBytes: 17e9 }, { id: "emb", sizeBytes: 9e10, isEmbeddingOnly: true }]), candidate)).toEqual({
      judge: { provider: "ollama", model: "big:27b" },
      selfJudged: false,
    });
    expect(pickJudge(scan([{ id: "small:1b", sizeBytes: 1e9 }]), candidate)).toEqual({ judge: candidate, selfJudged: true });
  });

  it("frames material and answer as data and numbers the checklist", () => {
    const c = { instructions: "Edit this.", material: "Original text.", checklist: ["Keeps facts", "Adds nothing"] } as WritingCase;
    expect(userPrompt(c)).toBe("Edit this.\n\n<material>\nOriginal text.\n</material>");
    expect(userPrompt({ instructions: "Write a poem.", material: "" })).toBe("Write a poem.");
    const p = judgePrompt(c, "Edited text.");
    expect(p).toContain("<answer>\nEdited text.\n</answer>");
    expect(p).toContain("Checklist:\n1. Keeps facts\n2. Adds nothing");
  });
});

/** Two models behind a fake Ollama: "plain:1b" writes a vague answer, "crisp:9b" a clear one. The judge (a format call) is scripted. */
function writers(opts: { judgeBroken?: boolean } = {}) {
  return fakeOllama({
    models: [
      { name: "plain:1b", size: 1e9 },
      { name: "crisp:9b", size: 9e9 },
    ],
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as { model: string; format?: unknown; messages: { content: string }[] };
      res.writeHead(200);
      const reply = (content: string) => res.end(ndjson([{ message: { content } }, { done: true, eval_count: 7 }]));
      if (body.format) {
        if (opts.judgeBroken) return reply("I think it is fine.");
        const answer = /<answer>\n([\s\S]*?)\n<\/answer>/.exec(body.messages.at(-1)!.content)?.[1] ?? "";
        const good = !answer.includes("basically");
        return reply(JSON.stringify({ verdicts: [1, 2, 3, 4].map((item) => ({ item, met: good || item === 1, reason: good ? "Yes." : "No." })) }));
      }
      reply(body.model === "plain:1b" ? "A context window is basically the stuff a model has." : "A context window is how much text a model can consider at once, like the pages you can keep open on a desk.");
    },
  });
}

async function writingCaseId(app: Awaited<ReturnType<typeof bootApp>>["app"]): Promise<string> {
  const { cases } = await getJson<{ cases: WritingCase[] }>(app, "/api/writing/cases");
  expect(cases).toHaveLength(6);
  expect(cases.every((c) => c.source === "sample")).toBe(true);
  return cases.find((c) => c.task === "writing")!.id;
}

const run = async (app: Awaited<ReturnType<typeof bootApp>>["app"], model: string, caseId: string) =>
  readSse<WritingStreamEvent>(await postJson(app, "/api/writing/runs", { candidate: { provider: "ollama", model }, caseIds: [caseId] }));

describe("writing bench over the API", () => {
  it("runs two models, judges each with the other, then learns from a blind choice", async () => {
    const { app } = await bootApp({ ollama: writers() });
    await getJson(app, "/api/engines?refresh=1");
    const caseId = await writingCaseId(app);

    const plain = await run(app, "plain:1b", caseId);
    expect(plain[0]).toMatchObject({ type: "started", total: 1, judgeModel: "crisp:9b", selfJudged: false });
    const plainAnswer = plain.find((e) => e.type === "answer");
    expect(plainAnswer?.type === "answer" && plainAnswer.answer).toMatchObject({ judgeModel: "crisp:9b", error: null, judgeError: null });
    // 4 judged items, 1 met.
    expect(plainAnswer?.type === "answer" && plainAnswer.answer.score).toBeCloseTo(1 / 4);
    expect(plain.at(-1)).toMatchObject({ type: "done" });

    const crisp = await run(app, "crisp:9b", caseId);
    expect(crisp[0]).toMatchObject({ judgeModel: "plain:1b" });
    expect(crisp.find((e) => e.type === "answer")?.type === "answer" && (crisp.find((e) => e.type === "answer") as { answer: { score: number } }).answer.score).toBe(1);

    const { pair } = await getJson<NextPairReply>(app, "/api/writing/pair");
    expect(pair).not.toBeNull();
    expect(JSON.stringify(pair)).not.toMatch(/plain:1b|crisp:9b/); // blind: no model names before the choice
    const crispSide = pair!.a.text.includes("pages you can keep open") ? "a" : "b";
    const reveal = (await (await postJson(app, "/api/writing/preferences", { aAnswerId: pair!.a.answerId, bAnswerId: pair!.b.answerId, choice: crispSide })).json()) as PreferenceReveal;
    expect(reveal[crispSide].model).toBe("crisp:9b");
    expect(reveal.judgeAgreed).toBe(true);

    const summary = await getJson<WritingSummary>(app, "/api/writing/summary");
    expect(summary.comparisons).toBe(1);
    expect(summary.judgeAgreement).toEqual({ agreed: 1, compared: 1 });
    expect(summary.stats.map((s) => [s.model, s.wins, s.losses, s.answered])).toEqual([
      ["crisp:9b", 1, 0, 1],
      ["plain:1b", 0, 1, 1],
    ]);
  });

  it("keeps an answer the judge couldn't grade: unscored, but still comparable", async () => {
    const { app } = await bootApp({ ollama: writers({ judgeBroken: true }) });
    await getJson(app, "/api/engines?refresh=1");
    const caseId = await writingCaseId(app);
    const events = await run(app, "plain:1b", caseId);
    const answer = events.find((e) => e.type === "answer");
    expect(answer?.type === "answer" && answer.answer).toMatchObject({ score: null, error: null, judgeError: "The judge's reply wasn't the expected checklist JSON." });
    await run(app, "crisp:9b", caseId);
    expect((await getJson<NextPairReply>(app, "/api/writing/pair")).pair).not.toBeNull();
  });

  it("says why there's nothing to compare yet, and refuses comparing a model with itself", async () => {
    const { app } = await bootApp({ ollama: writers() });
    await getJson(app, "/api/engines?refresh=1");
    expect(await getJson<NextPairReply>(app, "/api/writing/pair")).toEqual({ pair: null, reason: expect.stringMatching(/at least two models/) });
    const caseId = await writingCaseId(app);
    const ids = [run(app, "plain:1b", caseId), run(app, "plain:1b", caseId)];
    const answers = (await Promise.all(ids)).flat().filter((e) => e.type === "answer") as { answer: { id: string } }[];
    const res = await postJson(app, "/api/writing/preferences", { aAnswerId: answers[0]!.answer.id, bAnswerId: answers[1]!.answer.id, choice: "a" });
    expect(res.status).toBe(422);
  });

  it("lets the user edit, add and delete cases, with validation", async () => {
    const { app } = await bootApp();
    const id = await writingCaseId(app);
    const body = { title: "My reply to Prof. Ortiz", task: "email_reply", instructions: "Reply yes.", material: "Can you present on Friday?", checklist: ["Says yes"], bannedPhrases: [] };
    const updated = await fetch(`${app.url}/api/writing/cases/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(((await updated.json()) as { case: WritingCase }).case).toMatchObject({ source: "user", task: "email_reply", title: "My reply to Prof. Ortiz" });
    expect((await postJson(app, "/api/writing/cases", { ...body, checklist: [] })).status).toBe(422);
    expect((await postJson(app, "/api/writing/cases", body)).status).toBe(201);
    expect((await fetch(`${app.url}/api/writing/cases/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await getJson<{ cases: WritingCase[] }>(app, "/api/writing/cases")).cases).toHaveLength(6);
  });
});

describe("facts checked by code", () => {
  it("accepts either wording and never a piece of a longer number or word", () => {
    const met = (answer: string, fact: string) => factVerdicts(answer, [fact])[0]!.met;
    expect(met("Recall reached 74 percent.", "74% | 74 percent")).toBe(true);
    expect(met("Recall reached 174%.", "74%")).toBe(false);
    expect(met("It took 7.41 s.", "41")).toBe(false);
    expect(met("It took 41.5 s.", "41")).toBe(false);
    expect(met("It was 41.", "41")).toBe(true);
    expect(met("Deadline: 20   March", "20 march")).toBe(true);
    expect(met("The category", "cat")).toBe(false);
  });

  it("lists checks that can't tell versions apart", () => {
    const v = (criterion: string, ok: boolean) => ({ criterion, met: ok, reason: "", by: "rule" as const });
    const out = uninformativeChecks([
      { caseTitle: "T", verdicts: [v("easy", true), v("hard", false), v("useful", true)] },
      { caseTitle: "T", verdicts: [v("easy", true), v("hard", false), v("useful", false)] },
    ]);
    expect(out).toEqual({ checks: 3, uninformative: [{ caseTitle: "T", criterion: "easy", met: true }, { caseTitle: "T", criterion: "hard", met: false }] });
  });
});

describe("comparing two versions of the app", () => {
  it("runs both through the app's own chat, pairs them by seed, and leaves no conversation behind", async () => {
    const seen: { seed: number | undefined; guided: boolean; tools: boolean }[] = [];
    const { app } = await bootApp({
      ollama: fakeOllama({
        models: [{ name: "m", size: 1e9 }],
        chat: (_req, raw, res) => {
          const body = JSON.parse(raw) as { options?: { seed?: number }; tools?: unknown; messages: { content: string }[] };
          const guided = body.messages.some((m) => m.content.includes("Writing an email:"));
          seen.push({ seed: body.options?.seed, guided, tools: body.tools !== undefined });
          res.end(ndjson([{ message: { content: guided ? "Yes, Friday at 15:00 works." : "Yes, that works." } }, { done: true, eval_count: 5 }]));
        },
      }),
    });
    for (const c of (await getJson<{ cases: WritingCase[] }>(app, "/api/writing/cases")).cases) await fetch(`${app.url}/api/writing/cases/${c.id}`, { method: "DELETE" });
    for (let i = 0; i < 6; i++) {
      const body = { title: `Mail ${i}`, task: "email_reply", instructions: `Write a reply to this email, number ${i}`, material: "", checklist: [], facts: ["15:00", "Yes"] };
      expect((await postJson(app, "/api/writing/cases", body)).status).toBe(201);
    }
    const version = (label: string, directives: boolean) => ({ label, candidate: { provider: "ollama", model: "m" }, switches: { directives, claimCheck: true, queryRewrite: true, wholeDocument: true } });
    const events = await readSse<CompareStreamEvent>(await postJson(app, "/api/writing/compare", { a: version("Without", false), b: version("With", true), repeats: 2, seed: 5 }));
    expect(events[0]).toEqual({ type: "started", total: 24, judgeModel: null, selfJudged: true });
    expect(events.filter((e) => e.type === "answer")).toHaveLength(24);
    expect(events.at(-1)).toMatchObject({ type: "done", comparison: { a: "Without", b: "With", cases: 6, meanA: 0.5, meanB: 1, outcome: "better", checks: 12 } });
    const done = events.at(-1);
    expect(done?.type === "done" && done.comparison.uninformative.every((u) => u.criterion === "States: Yes")).toBe(true);
    expect(seen.map((s) => s.guided)).toEqual([...Array<boolean>(12).fill(false), ...Array<boolean>(12).fill(true)]);
    expect(new Set(seen.map((s) => s.seed))).toEqual(new Set([5, 6]));
    expect((await getJson<{ conversations: Conversation[] }>(app, "/api/conversations")).conversations).toEqual([]);

    // The same model may now be compared blind, because the versions differ; the names show only after the choice.
    const { pair } = await getJson<NextPairReply>(app, "/api/writing/pair");
    expect(JSON.stringify(pair)).not.toMatch(/Without|With"/);
    const reveal = (await (await postJson(app, "/api/writing/preferences", { aAnswerId: pair!.a.answerId, bAnswerId: pair!.b.answerId, choice: pair!.a.text.includes("15:00") ? "a" : "b" })).json()) as PreferenceReveal;
    expect([reveal.a.model, reveal.b.model].sort()).toEqual(["With (m)", "Without (m)"]);
    const summary = await getJson<WritingSummary>(app, "/api/writing/summary");
    expect(summary.versionChoices).toEqual([{ a: "With", b: "Without", aWins: 1, bWins: 0, ties: 0, clear: false }]);
    expect(done?.type === "done" && done.comparison.outcomes).toEqual({ a: { right: 0, wrong: 12, declined: 0 }, b: { right: 12, wrong: 0, declined: 0 } });
    expect(summary.stats).toEqual([]); // a comparison of versions isn't a measure of the model alone
  });
});
