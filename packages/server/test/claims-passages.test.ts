import { describe, expect, it } from "vitest";
import type { ChatEvent, ChatRequest } from "@co/core";
import { readOption } from "../src/answer-probability.ts";
import { evidenceFor, splitClaims } from "../src/claim-check.ts";
import { bestPassages, rankByKeywords, splitPassages } from "../src/passages.ts";
import { rewriteFollowUp } from "../src/query-rewrite.ts";
import { extractSearchTerms, inDocumentOrder } from "../src/rag.ts";

const signal = new AbortController().signal;
async function* events(list: ChatEvent[]): AsyncGenerator<ChatEvent> {
  yield* list;
}

describe("search terms and passages", () => {
  it("keeps words of any script whole", () => {
    expect(extractSearchTerms("Größe der Prüfung für Übungen")).toEqual(["Größe", "der", "Prüfung", "für", "Übungen"]);
    expect(extractSearchTerms("Что такое память?")).toEqual(["Что", "такое", "память"]);
    expect(extractSearchTerms("self-contained src/watchdog.ts ERR_WDDM_0x117.")).toEqual(["self-contained", "src/watchdog.ts", "ERR_WDDM_0x117"]);
  });

  it("matches word forms, gives each passage its page, and returns the best in document order", () => {
    const passages = splitPassages("[page 1]\nOur methods.\n\n[page 2]\nThe limitation is cohort size.\n\n[page 3]\nWe conclude that one limitation remains.");
    expect(passages.map((p) => p.page)).toEqual([1, 2, 3]);
    expect(bestPassages(passages, "limitations and conclusions", 2).map((p) => p.page)).toEqual([2, 3]);
    expect(rankByKeywords(["nothing here"], "zebra")).toEqual([]);
    // Numbers match exactly: 41 isn't 410.
    expect(rankByKeywords(["410 animals", "41 animals"], "41").map((r) => r.index)).toEqual([1]);
  });

  it("orders retrieved passages by document, then page, then line, keeping the best document first", () => {
    const p = (source: string, startLine: number) => ({ citation: { source, startLine, score: 0, snippet: "" } });
    const order = inDocumentOrder([p("b.pdf#page=10", 1), p("a.md", 5), p("b.pdf#page=2", 40), p("b.pdf#page=2", 1)]);
    expect(order.map((x) => `${x.citation.source}:${x.citation.startLine}`)).toEqual(["b.pdf#page=2:1", "b.pdf#page=2:40", "b.pdf#page=10:1", "a.md:5"]);
  });
});

describe("splitting a reply into claims", () => {
  it("keeps citations with their sentence and abbreviations inside it", () => {
    const claims = splitClaims(
      "## Findings\n\nSmith et al. found higher recall in 2024 [1, p. 6]. Costs fell by 3.5 points overall. [2, pp. 4–5]\n\n- Both groups improved their scores [1], [3]\n- **Short.**\n\n| a | b |\n\nDoes it scale to more data? The paper does not report any energy figures.\n\n## References\n[1] A. Smith, Some long title here, 2024.",
    );
    expect(claims.map((c) => c.text)).toEqual(["Smith et al. found higher recall in 2024 [1, p. 6].", "Costs fell by 3.5 points overall. [2, pp. 4–5]", "Both groups improved their scores [1], [3]"]);
    expect(claims.map((c) => [c.sources, c.pages])).toEqual([[[1], [6]], [[2], [4, 5]], [[1, 3], []]]);
  });

  it("looks for a claim on the page it cites, else in the passage that shares its words", () => {
    const corpus = [
      { source: 1, page: 1, text: "Recall rose." },
      { source: 1, page: 6, text: "Costs fell." },
      { source: 2, page: 6, text: "Unrelated." },
    ];
    expect(evidenceFor({ text: "x", sources: [1], pages: [6] }, corpus)).toMatchObject({ source: 1, page: 6, text: "Costs fell." });
    expect(evidenceFor({ text: "x", sources: [9], pages: [] }, corpus)).toBeNull();
    const long = [{ source: null, page: 1, text: "apple ".repeat(900) }, { source: null, page: 2, text: "The zebra cohort was small." }];
    expect(evidenceFor({ text: "The zebra cohort was small", sources: [], pages: [] }, long)?.page).toBe(2);
  });
});

describe("one-token answers", () => {
  const ask = (list: ChatEvent[], seen?: ChatRequest[]) =>
    readOption((r) => (seen?.push(r), events(list)), { model: "m", messages: [], canThink: true }, ["yes", "no"], signal);

  it("adds up the spellings of each answer and normalises them", async () => {
    const seen: ChatRequest[] = [];
    const r = await ask([{ type: "text", delta: "Yes" }, { type: "usage", usage: { firstTokenOptions: [{ token: "Yes", logprob: Math.log(0.5) }, { token: " yes", logprob: Math.log(0.1) }, { token: "No", logprob: Math.log(0.2) }] } }], seen);
    expect(r?.measured).toBe(true);
    expect(r?.probabilities.yes).toBeCloseTo(0.75, 6);
    expect(seen[0]).toMatchObject({ maxTokens: 1, temperature: 0, logprobs: true, think: false });
  });

  it("falls back to the word itself, and gives no reading when the model said something else", async () => {
    expect(await ask([{ type: "text", delta: "no" }])).toEqual({ probabilities: { yes: 0, no: 1 }, measured: false });
    expect(await ask([{ type: "text", delta: "<think>" }])).toBeNull();
    expect(await ask([{ type: "usage", usage: { firstTokenOptions: [{ token: "The", logprob: -0.01 }, { token: "yes", logprob: -6 }] } }])).toBeNull();
  });
});

describe("rewriting a follow-up", () => {
  const history = [{ role: "user" as const, content: "Compare the two motors" }, { role: "assistant" as const, content: "A is faster; B is cheaper." }];
  const run = (reply: string, message = "what about the second one?", h = history) =>
    rewriteFollowUp(() => events([{ type: "text", delta: reply }]), { model: "m", history: h, message, canThink: false }, signal);

  it("returns the standalone question, and null when there is nothing to use", async () => {
    expect(await run('{"question":"How does motor B perform?"}')).toBe("How does motor B perform?");
    expect(await run('{"question":"What about the second one?"}')).toBeNull(); // unchanged
    expect(await run("not json")).toBeNull();
    expect(await run('{"question":"x?"}', "hi", [])).toBeNull(); // no earlier turns: nothing is asked
  });
});
