import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@co/core";
import { restsOnMemory } from "../src/memory-note.ts";
import { bootApp, fakeOllama, ndjson, postJson, readSse } from "./harness.ts";

const note = (request: string, reply: string) => restsOnMemory(reply, request, request);

describe("a reply that rests on the model's memory", () => {
  it.each([
    ["Who wrote The Master and Margarita?", "It was written by Mikhail Bulgakov."],
    ["What is the capital of Australia?", "The capital is Canberra."],
    ["When did the Berlin Wall fall?", "It fell on 9 November 1989."],
    ["How tall is Mont Blanc?", "Mont Blanc is about 4,806 metres tall."],
    ["Who discovered penicillin?", "**Penicillin** was discovered by Alexander Fleming."],
    ["Tell me about the history of chess", "The game came to Europe through Persia in the 9th or 10th century."],
    ["Which papers introduced transformers?", "- *Attention Is All You Need* by Vaswani et al., published in 2017"],
    ["How many bones does an adult have?", "An adult has 206 bones."],
  ])("is noticed: %s", (request, reply) => expect(note(request, reply)).toBe(true));

  it.each([
    ["Rewrite this: the meeting is on 3 May with Dana Cole", "The meeting with Dana Cole takes place on 3 May 2026."],
    ["Translate to German: see you in spring", "Wir sehen uns im Frühling, liebe Grüße aus Berlin 2024"],
    ["Hi!", "Hello! How can I help you today?"],
    ["Write a Python function that adds two numbers", "Here is one, tested with Python 3.12 and NumPy."],
    ["Write a short story about a lighthouse", "The keeper, whose name was Elias Thorn, had lived there since 1911."],
    ["I have 3 apples and Dana Cole has 14. Who has more?", "It is clear that Dana Cole has more, with 14."],
    ["How do I stay focused while working?", "Take short breaks, turn off notifications and work on one thing at a time."],
    ["Shorten my email to Ms Ortiz", "Dear Ms Ortiz, I will send it by Friday. Best, Andre Novak"],
    ["Draft a polite reply that says no", "Thank you for asking. I can't make it this time, but I hope it goes well."],
    ["What should I cook tonight?", "A vegetable soup is quick. Serve it with bread."],
  ])("is left alone: %s", (request, reply) => expect(note(request, reply)).toBe(false));
});

describe("in chat", () => {
  async function ask(content: string, extra: Record<string, unknown> = {}) {
    const { app } = await bootApp({ ollama: fakeOllama({ chat: (_q, _b, res) => void res.end(ndjson([{ message: { content: "It was Alexander Fleming, in 1928." } }, { done: true }])) }) });
    const { conversation } = (await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } };
    const events = await readSse<ChatStreamEvent>(await postJson(app, `/api/conversations/${conversation.id}/messages`, { provider: "ollama", model: "m", effort: "instant", content, ...extra }));
    const done = events.find((e) => e.type === "done");
    return done?.type === "done" ? done.message.receipt?.fromMemory : undefined;
  }
  it("marks an answer without a source, and not one that had a document", async () => {
    expect(await ask("Who discovered penicillin?")).toBe(true);
    expect(await ask("Who discovered it?", { attachment: { name: "a.txt", content: "Penicillin: Alexander Fleming, 1928." } })).toBeUndefined();
  });
});
