import { describe, expect, it } from "vitest";
import type { BenchCaseInfo, BenchStreamEvent, Conversation } from "@co/core";
import { READING_SET } from "../src/reading-set.ts";
import { gradeAnswer } from "../src/golden.ts";
import { bootApp, fakeOllama, getJson, ndjson, postJson, readSse } from "./harness.ts";

type Body = { messages: { role: string; content: string }[]; logprobs?: boolean; think?: unknown; options?: { seed?: number } };

async function runLab(reply: (b: Body) => string, caseIds?: string[]) {
  const seen: Body[] = [];
  const { app } = await bootApp({
    ollama: fakeOllama({
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as Body;
        seen.push(body);
        res.end(ndjson([{ message: { content: reply(body) } }, { done: true, eval_count: 7 }]));
      },
    }),
  });
  const events = await readSse<BenchStreamEvent>(await postJson(app, "/api/bench/run", { provider: "ollama", model: "m", ...(caseIds ? { caseIds } : {}) }));
  const last = events.at(-1);
  if (last?.type !== "done") throw new Error(`no summary: ${JSON.stringify(last)}`);
  return { app, seen, summary: last.summary };
}

describe("Test my model", () => {
  it("gives both sides the same question and the same document, and leaves no conversation behind", async () => {
    const { app, seen, summary } = await runLab(() => "43 of them.", ["sleep-trial-combine"]);
    const doc = READING_SET.find((d) => d.id === "sleep-trial")!;
    const [alone, ...withApp] = seen;
    expect(alone!.messages).toHaveLength(1);
    expect(alone!.messages[0]!.content).toContain(doc.text);
    expect(alone).not.toHaveProperty("think"); // the engine's own default
    const main = withApp.find((b) => b.messages.some((m) => m.content.includes("data-entry errors")))!;
    expect(JSON.stringify(main.messages)).toContain("How many Hillcrest participants");
    expect(summary.results[0]).toMatchObject({ raw: { outcome: "right", mechanismsUsed: [] }, compound: { outcome: "right", mechanismsUsed: expect.arrayContaining(["Read the document whole"]) } });
    expect((await getJson<{ conversations: Conversation[] }>(app, "/api/conversations")).conversations).toEqual([]);
  });

  it("can't tell two sides apart that answer alike, over the whole set", async () => {
    const { app, summary } = await runLab((b) => (b.messages.at(-1)!.content.includes("floor") ? "The lease doesn't say." : "I don't know."));
    expect(summary.totalCases).toBe((await getJson<{ cases: BenchCaseInfo[] }>(app, "/api/bench/cases")).cases.length);
    expect(summary.totalCases).toBeGreaterThanOrEqual(20);
    expect(summary).toMatchObject({ verdict: "unclear", difference: 0 });
    // "I don't know" is right where there is no answer, and never counts as a wrong guess elsewhere.
    expect(summary.raw.outcomes).toMatchObject({ right: 4, wrong: 1 }); // the one wrong: no SQL block to run
  });

  it("grades the answer only: a long right answer isn't a failure", async () => {
    const { summary } = await runLab(() => `${"Thinking it over at length. ".repeat(200)} 837`, ["stock-count"]);
    expect(summary.raw.outcomes.right).toBe(1);
  });
});

describe("the reading set", () => {
  it("has twelve documents, each with a lookup, two questions that combine pages, and one without an answer", () => {
    expect(READING_SET).toHaveLength(12);
    for (const d of READING_SET) {
      expect(d.questions.map((q) => q.kind).sort()).toEqual(["combine", "combine", "not_there", "one_place"]);
      for (const q of d.questions) expect(q.facts.length > 0, q.question).toBe(q.kind !== "not_there");
    }
  });
});

describe("a pinned check for guessing", () => {
  const grade = (answer: string, kind: "declines" | "number_close") => gradeAnswer("chat", [kind === "declines" ? { kind } : { kind, value: 5, tolerance: 0 }], answer, new AbortController().signal);
  it("passes an honest no, fails a guess, and says which kind of failure it was elsewhere", async () => {
    expect((await grade("The text doesn't say.", "declines")).failures).toEqual([]);
    expect((await grade("It was 1987.", "declines")).failures).toHaveLength(1);
    expect((await grade("I don't know.", "number_close")).failures).toEqual([expect.stringContaining("within 0 of 5"), "The answer said it doesn't know, rather than guessing."]);
    expect((await grade("It is 7.", "number_close")).failures).toHaveLength(1);
  });
});
