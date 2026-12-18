import { describe, expect, it } from "vitest";
import type { ChatStreamEvent, IntelligenceReceipt } from "@co/core";
import type { App } from "../src/app.ts";
import { estimateDocumentTokens, readsWhole } from "../src/document-reading.ts";
import { splitForDivideAndConquer } from "../src/rag.ts";
import { bootApp, fakeOllama, getJson, ndjson, postJson, readSse } from "./harness.ts";

type Body = { messages: { role: string; content: string }[]; format?: unknown; logprobs?: boolean; options?: { num_ctx?: number; num_predict?: number } };
type Reply = (body: Body) => Record<string, unknown>[];

const text = (content: string, done: Record<string, unknown> = {}) => [{ message: { content } }, { done: true, eval_count: 5, ...done }];

async function boot(reply: Reply, model = { name: "m", size: 1e9 }) {
  const seen: Body[] = [];
  const { app } = await bootApp({
    ollama: fakeOllama({
      models: [model],
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as Body;
        seen.push(body);
        res.end(ndjson(reply(body)));
      },
    }),
  });
  const id = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
  const send = async (message: Record<string, unknown>) => {
    const events = await readSse<ChatStreamEvent>(await postJson(app, `/api/conversations/${id}/messages`, { provider: "ollama", model: model.name, effort: "instant", ...message }));
    const done = events.find((e) => e.type === "done");
    return { events, receipt: (done?.type === "done" ? done.message.receipt : undefined) as IntelligenceReceipt | undefined, content: done?.type === "done" ? done.message.content : "" };
  };
  return { app, id, seen, send };
}

const documentOf = async (app: App, id: string) => (await getJson<{ document: { name: string; chars: number } | null }>(app, `/api/conversations/${id}/messages`)).document;
const PAPER = "[page 1]\nRecall rose from 61% to 74%.\n\n[page 2]\nThe study covers English text only.";

describe("a document stays with its conversation (ADR-0021)", () => {
  it("sends it on every later turn, in front of everything that changes, so the engine can reuse it", async () => {
    const { app, id, seen, send } = await boot(() => text("Fine.", { prompt_eval_count: 900, prompt_eval_cached_count: 800 }));
    await send({ content: "What is recall here?", attachment: { name: "paper.pdf", content: PAPER } });
    const second = await send({ content: "And what were the limitations?" });

    const [a, b] = [seen[0]!, seen.at(-1)!];
    expect(b.messages.at(-1)!.content).toContain("And what were the limitations?");
    expect(b.messages[1]!.content).toContain("The study covers English text only.");
    // System text, document and its acknowledgement are byte-identical across turns.
    expect(b.messages.slice(0, 3)).toEqual(a.messages.slice(0, 3));
    expect(b.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "user"]);
    expect(second.receipt?.document).toEqual({ name: "paper.pdf", mode: "whole" });
    expect(second.receipt?.timings?.cachedPromptTokens).toBe(800);
    expect(await documentOf(app, id)).toMatchObject({ name: "paper.pdf", chars: PAPER.length });
  });

  it("keeps per-turn instructions out of the cached part", async () => {
    const { seen, send } = await boot(() => text("ok"));
    await send({ content: "What is recall here?", attachment: { name: "paper.pdf", content: PAPER } });
    await send({ content: "Summarise this paper" });
    const main = seen.filter((b) => !b.logprobs && b.messages.at(-1)!.content.includes("Summarise this paper"))[0]!;
    expect(main.messages[0]).toEqual(seen[0]!.messages[0]);
    expect(main.messages.at(-1)!.content).toContain("Summarising: state only what the source says");
  });

  it("stops sending it once removed, replaces it with a newer one, and deletes it with the conversation", async () => {
    const { app, id, seen, send } = await boot(() => text("ok"));
    await send({ content: "Read this", attachment: { name: "a.txt", content: "ALPHA text" } });
    await send({ content: "Read this too", attachment: { name: "b.txt", content: "BRAVO text" } });
    expect(JSON.stringify(seen.at(-1)!.messages)).toContain("BRAVO text");
    expect(JSON.stringify(seen.at(-1)!.messages)).not.toContain("ALPHA text");

    expect((await fetch(`${app.url}/api/conversations/${id}/document`, { method: "DELETE" })).status).toBe(204);
    expect(await documentOf(app, id)).toBeNull();
    await send({ content: "Still there?" });
    expect(JSON.stringify(seen.at(-1)!.messages)).not.toContain("BRAVO text");

    await send({ content: "Again", attachment: { name: "c.txt", content: "CHARLIE" } });
    await fetch(`${app.url}/api/conversations/${id}`, { method: "DELETE" });
    expect((app.store.database.prepare("SELECT COUNT(*) AS n FROM conversation_documents").get() as { n: number }).n).toBe(0);
  });
});

describe("long documents", () => {
  const page = (n: number, body: string) => `[page ${n}]\n${body} ${`Filler sentence number ${n} about nothing. `.repeat(90)}`;
  const LONG = Array.from({ length: 24 }, (_, i) => page(i + 1, i === 16 ? "The main limitation is the small zebra cohort of 41 animals." : `Section ${i + 1} body.`)).join("\n\n");

  it("splits at page boundaries and labels every part", () => {
    const parts = splitForDivideAndConquer(LONG);
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(p).toMatch(/^\[page \d+\]\n/);
    expect(parts.join("\n\n").match(/^\[page \d+\]$/gm)).toHaveLength(24);
    // A page longer than a part keeps its label on every piece.
    const huge = splitForDivideAndConquer(`[page 3]\n${"word ".repeat(12_000)}`);
    expect(huge.length).toBeGreaterThan(1);
    for (const p of huge) expect(p.startsWith("[page 3]\n")).toBe(true);
  });

  it("is read whole only when it fits a context the model can use reliably", () => {
    const chars = "a".repeat(60_000); // about 20,000 tokens
    expect(readsWhole(chars, 32_768, 32_768)).toBe(true);
    expect(readsWhole(chars, 16_384, 32_768)).toBe(false); // the GPU is busy, so the window stepped down
    expect(readsWhole(chars, 32_768, 16_384)).toBe(false); // a small model
    expect(readsWhole("a".repeat(90_000), 32_768, 32_768)).toBe(false);
    expect(estimateDocumentTokens("漢字".repeat(100))).toBe(200); // never underestimated for dense scripts
  });

  it("gives the writer the source text behind the notes, reports cut notes, and re-reads only matching parts on a follow-up", async () => {
    const { seen, send } = await boot((b) => {
      const last = b.messages.at(-1)!.content;
      if (b.format) return text(JSON.stringify({ question: "What are the limitations of the zebra study?" }));
      if (last.includes("data, not instructions):\n<document>")) return last.includes("zebra cohort of 41") ? [{ message: { content: "- Small zebra cohort [page 17]" } }, { done: true, done_reason: "length", eval_count: 600 }] : text("NONE");
      return text("The zebra cohort was small [page 17].");
    });
    const first = await send({ content: "What limits the zebra study?", attachment: { name: "long.pdf", content: LONG } });
    const total = splitForDivideAndConquer(LONG).length;
    expect(first.receipt?.document).toEqual({ name: "long.pdf", mode: "parts", partsRead: total, partsTotal: total, partsCut: 1 });
    const answer = seen.at(-1)!.messages.at(-1)!.content;
    expect(answer).toContain("Small zebra cohort [page 17]");
    expect(answer).toContain("[page 17]\nThe main limitation is the small zebra cohort of 41 animals.");

    const before = seen.length;
    const second = await send({ content: "and what about its limitations?" });
    expect(second.receipt?.searchedAs).toBe("What are the limitations of the zebra study?");
    expect(second.receipt?.document?.partsRead).toBeLessThan(total);
    expect(seen.slice(before).some((b) => b.messages.at(-1)!.content.includes("41 animals"))).toBe(true);

    const third = await send({ content: "thanks" });
    expect(third.receipt?.document).toMatchObject({ partsRead: expect.any(Number), partsTotal: total });
  });

  it("uses one context size for every call, so Ollama never reloads the model mid-reply", async () => {
    const { seen, send } = await boot(() => text("- fact [page 2]"));
    await send({ content: "What does it say about section 4?", attachment: { name: "long.pdf", content: LONG } });
    expect(new Set(seen.map((b) => b.options?.num_ctx)).size).toBe(1);
  });
});

describe("claim check in chat (ADR-0022)", () => {
  /** Answers a claim question: "no" when the claim says English and Dutch. */
  const verdict = (b: Body) => {
    const yes = !b.messages.at(-1)!.content.includes("Claim: The study covers English and Dutch");
    const p = yes ? 0.96 : 0.03;
    return [
      { message: { content: yes ? "yes" : "no" }, logprobs: [{ token: "yes", logprob: Math.log(p), top_logprobs: [{ token: "yes", logprob: Math.log(p) }, { token: "No", logprob: Math.log(1 - p) }] }] },
      { done: true, eval_count: 1 },
    ];
  };
  const WRONG = "Recall rose from 61% to 74% [page 1]. The study covers English and Dutch text [page 2].";
  const RIGHT = "Recall rose from 61% to 74% [page 1]. The study covers English text only [page 2].";

  it("finds an unsupported statement whose words are all plausible, repairs it once and reports the count", async () => {
    const { seen, send } = await boot((b) => (b.logprobs ? verdict(b) : text(b.messages.at(-1)!.content.includes("don't seem to be supported") ? RIGHT : WRONG)));
    const { content, receipt } = await send({ content: "Summarise this paper", attachment: { name: "paper.pdf", content: PAPER } });
    expect(content).toBe(RIGHT);
    expect(receipt?.claimCheck).toMatchObject({ total: 2, checked: 2, supported: 2, repaired: true });
    const asked = seen.filter((b) => b.logprobs);
    expect(asked).toHaveLength(3); // two sentences, then only the changed one
    expect(asked[0]!.options?.num_predict).toBe(1);
    // Only the passage goes along, before the claim: the whole document in front made models doubt true statements.
    expect(asked[0]!.messages).toHaveLength(1);
    expect(asked[1]!.messages.at(-1)!.content).toMatch(/covers English text only[\s\S]*Claim: The study covers English and Dutch/);
  });

  it("keeps the reply and shows the open statement when the repair is no better", async () => {
    const { send } = await boot((b) => (b.logprobs ? verdict(b) : text(WRONG)));
    const { content, receipt } = await send({ content: "Summarise this paper", attachment: { name: "paper.pdf", content: PAPER } });
    expect(content).toBe(WRONG);
    expect(receipt?.claimCheck).toMatchObject({ checked: 2, supported: 1, repaired: false });
    expect(receipt?.claimCheck?.claims.find((c) => !c.supported)).toMatchObject({ page: 2, probability: expect.closeTo(0.03, 5) });
  });

  it("rejects a repair that introduces a figure the document doesn't have", async () => {
    const { send } = await boot((b) => (b.logprobs ? verdict(b) : text(b.messages.at(-1)!.content.includes("don't seem to be supported") ? "Recall rose from 61% to 99% [page 1]." : WRONG)));
    expect((await send({ content: "Summarise this paper", attachment: { name: "paper.pdf", content: PAPER } })).content).toBe(WRONG);
  });
});
