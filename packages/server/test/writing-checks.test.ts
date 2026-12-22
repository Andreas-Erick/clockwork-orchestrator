import { describe, expect, it } from "vitest";
import {
  checkAgainstSource,
  checkConstraints,
  countBullets,
  countParagraphs,
  countWords,
  describeConstraints,
  detectWritingKind,
  parseConstraints,
  writingRepairPrompt,
} from "../src/writing-checks.ts";

const PAPER = [
  "[page 1]\nChunked Reading Improves Recall. Across 3 benchmarks, recall rose from 61% to 74%. We used 1,200 questions.",
  "[page 6]\nGains were largest for documents over 20K tokens (+19 points). Short documents: +1 point.",
  "[page 7]\nLimitations. English text only.",
].join("\n\n");

describe("detectWritingKind", () => {
  it.each([
    ["Summarise this paper in 5 bullet points", false, "summary"],
    ["What are the key findings?", true, "summary"],
    ["What does this paper say about short documents?", true, "summary"],
    ["Reply to Marcus: I can't do Thursday", false, "email"],
    ["Draft a reply declining the invitation", false, "email"],
    ["Write one paragraph explaining a context window", false, "prose"],
    ["Write a function that parses dates", false, null],
    ["Calculate the mean of these numbers", true, null],
    ["What's the capital of France?", false, null],
    ["What does this paper say?", false, null],
  ] as const)("%s → %s", (request, attached, kind) => {
    expect(detectWritingKind(request, attached)).toBe(kind);
  });
});

describe("parseConstraints", () => {
  it.each([
    ["Keep it under 120 words", { maxWords: 120 }],
    ["one paragraph (80–120 words)", { minWords: 80, maxWords: 120, paragraphs: 1 }],
    ["between 150 and 200 words", { minWords: 150, maxWords: 200 }],
    ["about 200 words", { minWords: 150, maxWords: 250 }],
    ["a 300-word abstract", { minWords: 225, maxWords: 375 }],
    ["at least 500 words", { minWords: 500 }],
    ["Summarise in 5 bullet points", { bullets: 5 }],
    ["three bullets, please", { bullets: 3 }],
    ["Write a paragraph on X", { paragraphs: 1 }],
    ["two short paragraphs", { paragraphs: 2 }],
    ["Replace these 3 words with synonyms", {}],
    ["Make 5 points about privacy", {}],
    ["Write about it", {}],
    ["Write a 1,500-word essay", { minWords: 1125, maxWords: 1875 }],
    ["between 1.000 and 1.500 words", { minWords: 1000, maxWords: 1500 }],
    ["under 1\u00a0200 words", { maxWords: 1200 }],
    ["Write 1 500 words on X", {}], // one number or two? better no check than the wrong one
    ["In 2025, 300 words was the norm. Keep it under 80 words", { maxWords: 80 }],
    ["Rewrite this email: send an abstract (at most 50 words) and the three paragraphs", {}],
    ["Shorten this to under 90 words:\n\nPlease send an abstract of 300 words and 5 bullets.", { maxWords: 90 }],
    ["Proofread the following text:\n\nAbstracts have two paragraphs.\n\nKeep it under 40 words", { maxWords: 40 }],
  ] as const)("%s", (request, expected) => {
    expect(parseConstraints(request)).toEqual(expected);
  });

  it("describes them in plain words", () => {
    expect(describeConstraints({ minWords: 80, maxWords: 120, paragraphs: 1 })).toEqual(["80–120 words", "1 paragraph"]);
    expect(describeConstraints({ maxWords: 120, bullets: 5 })).toEqual(["at most 120 words", "5 bullet points"]);
  });
});

describe("counting", () => {
  const reply = "## Summary\n\n- Recall rose from 61% to 74% [page 1].\n- Gains were largest over 20K tokens.\n1. Numbered too.\n\nA closing paragraph here.\n\n```js\nconst notCounted = 1;\n```";
  it("counts words, bullets and paragraphs as a reader sees them", () => {
    expect(countBullets(reply)).toBe(3);
    expect(countParagraphs(reply)).toBe(1); // headings, lists and code aren't paragraphs
    expect(countWords("Hello there, it's 9.5 percent — fine.")).toBe(6);
    expect(countWords(reply)).toBe(20); // list markers, the heading and the code block are left out
  });

  it("reports each broken limit", () => {
    const long = Array.from({ length: 130 }, () => "word").join(" ");
    expect(checkConstraints(long, { maxWords: 120 })).toEqual([{ kind: "too_long", detail: "It has 130 words; the limit asked for is 120." }]);
    expect(checkConstraints("- a\n- b", { bullets: 5, minWords: 10 }).map((p) => p.kind)).toEqual(["too_short", "bullet_count"]);
    expect(checkConstraints("Here is your paragraph:\n\nThe text.", { paragraphs: 1 })).toEqual([{ kind: "paragraph_count", detail: "It has 2 paragraphs; 1 was asked for." }]);
    expect(checkConstraints("- a\n- b\n- c", { bullets: 3 })).toEqual([]);
  });
});

describe("checkAgainstSource", () => {
  it("accepts figures and pages the document has, in other spellings too", () => {
    const ok = "- Recall rose from 61.0% to 74 % [page 1], over 1200 questions.\n- Largest gains above 20K tokens (+19 points) [page 6].\n- Only 3 benchmarks; English only (p. 7).";
    expect(checkAgainstSource(ok, PAPER, "Summarise this")).toEqual([]);
  });

  it("flags invented figures and pages the document doesn't have", () => {
    const bad = "1. Recall rose from 61% to 79% [page 1].\n2. Tested on 4,500 questions in 2024 [page 9].";
    expect(checkAgainstSource(bad, PAPER, "Summarise this")).toEqual([
      { kind: "figure_not_in_source", detail: "These figures aren't in the document: 79%, 4,500, 2024." },
      { kind: "page_not_in_source", detail: "It cites page 9, which the document doesn't have (pages 1, 6, 7)." },
    ]);
  });

  it("allows figures from the user's own request, list numbers, citations and small counts", () => {
    expect(checkAgainstSource("1. In 2026 recall was 74% [1].\n2. Five points, in 2 parts.", PAPER, "Summarise this for the 2026 report")).toEqual([]);
  });

  it("skips the page check when the document has no page markers", () => {
    expect(checkAgainstSource("See page 12.", "No markers here, 12 items.", "")).toEqual([]);
  });

  it("asks for one repair that keeps everything else", () => {
    const prompt = writingRepairPrompt([{ kind: "figure_not_in_source", detail: "These figures aren't in the document: 79%." }]);
    expect(prompt).toContain("- These figures aren't in the document: 79%.");
    expect(prompt).toContain("Use only figures and page numbers that appear in the document.");
    expect(writingRepairPrompt([{ kind: "too_long", detail: "x" }])).not.toContain("figures");
  });
});

describe("writing checks in chat", () => {
  type Body = { messages: { role: string; content: string }[] };
  type Event = { type: string; status?: string; detail?: string; message?: { content: string; receipt?: { writingCheck?: unknown } } };

  /** A chat app whose model gives these replies in turn (the last one repeats). */
  async function chat(replies: readonly string[], message: Record<string, unknown>) {
    const { bootApp, fakeOllama, ndjson, postJson, readSse } = await import("./harness.ts");
    const seen: Body[] = [];
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          seen.push(JSON.parse(raw) as Body);
          res.end(ndjson([{ message: { content: replies[Math.min(seen.length - 1, replies.length - 1)] } }, { done: true, eval_count: 9 }]));
        },
      }),
    });
    const convId = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
    const events = await readSse<Event>(await postJson(app, `/api/conversations/${convId}/messages`, { provider: "ollama", model: "m", effort: "instant", ...message }));
    return { seen, events, done: events.find((e) => e.type === "done")! };
  }

  it("guides a summary, catches an invented figure and a missing page, and keeps the repaired reply", async () => {
    const invented = "- Recall rose from 61% to 79% [page 1].\n- Gains were largest over 20K tokens [page 9].";
    const fixed = "- Recall rose from 61% to 74% [page 1].\n- Gains were largest over 20K tokens [page 6].";
    const { seen, events, done } = await chat([invented, fixed], { content: "Summarise this paper in 2 bullet points", attachment: { name: "paper.pdf", content: PAPER } });
    // The guidance changes per turn, so with a document it sits beside the question, after the cached document.
    expect(seen[0]!.messages.at(-1)!.content).toContain("Summarising: state only what the source says");
    expect(seen[0]!.messages[1]!.content).toContain("<attached_document");
    expect(seen[1]!.messages.at(-1)!.content).toContain("These figures aren't in the document: 79%.");
    expect(seen[1]!.messages.at(-1)!.content).toContain("It cites page 9");
    // The claim check (ADR-0022) reports its own progress afterwards; its tests are in document-chat.test.ts.
    const writing = events.filter((e) => e.type === "verification" && !e.detail?.startsWith("Checking statement"));
    expect(writing.map((e) => e.status)).toEqual(["checking", "repaired"]);
    expect(done.message!.content).toBe(fixed);
    expect(done.message!.receipt!.writingCheck).toEqual({ kind: "summary", constraints: ["2 bullet points"], sourceChecked: true, problems: [], repaired: true });
  });

  it("keeps the first reply when the repair is no better, and reports what is left", async () => {
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    const { seen, done } = await chat([long], { content: "Write a reply to Marcus in under 20 words" });
    expect(seen).toHaveLength(2); // the reply, then one repair
    expect(seen[0]!.messages[0]!.content).toContain("Writing an email:");
    expect(done.message!.content).toBe(long);
    expect(done.message!.receipt!.writingCheck).toEqual({ kind: "email", constraints: ["at most 20 words"], sourceChecked: false, problems: ["It has 40 words; the limit asked for is 20."], repaired: false });
  });

  it("leaves requests that aren't writing alone", async () => {
    const { seen, done } = await chat(["Paris."], { content: "What's the capital of France? One word." });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.messages[0]!.content).not.toMatch(/Writing:|Summarising:|Writing an email:/);
    expect(done.message!.receipt!.writingCheck).toBeUndefined();
  });
});
