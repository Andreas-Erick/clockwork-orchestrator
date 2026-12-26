import { describe, expect, it } from "vitest";
import type { StoredMessage } from "@co/core";
import { buildActiveWindowHistory, buildEpisodicLedger } from "../src/rag.ts";
import { bootApp, fakeOllama, ndjson, postJson, readSse } from "./harness.ts";

/** Rules the user states once must survive after their message leaves the window (ADR-0035). */
let clock = 0;
const user = (content: string): StoredMessage =>
  ({
    id: crypto.randomUUID(),
    conversationId: crypto.randomUUID(),
    role: "user",
    content,
    thinking: null,
    provider: null,
    model: null,
    status: "complete",
    usage: null,
    error: null,
    createdAt: new Date(Date.UTC(2026, 0, 1) + clock++ * 1_000).toISOString(),
  }) as StoredMessage;

describe("the rule list without a model", () => {
  it("records every one of 15 rules given one per turn", () => {
    const rules = Array.from({ length: 15 }, (_, i) => `You must follow rule ${i + 1}.`);
    const evicted: StoredMessage[] = [];
    let ledger = null;
    for (const r of rules) {
      evicted.push(user(r));
      ledger = buildEpisodicLedger(ledger, evicted);
    }
    expect(ledger!.constraints).toEqual(rules);
  });

  it("drops the oldest, not the newest, when there are more than it can carry", () => {
    const evicted = Array.from({ length: 30 }, (_, i) => user(`You must follow rule ${i + 1}.`));
    const { constraints } = buildEpisodicLedger(null, evicted);
    expect(constraints).toHaveLength(20);
    expect(constraints.at(-1)).toBe("You must follow rule 30.");
  });

  it("starts from the rules the model has read, and adds keyword matches only for newer messages", () => {
    const read = user("I never liked mornings.");
    const unread = user("Never use tables.");
    const ledger = buildEpisodicLedger(
      { constraints: [], verifiedFacts: [], decisions: [], compactedCount: 1, updatedAt: "", rules: ["Reply in Dutch"], rulesReadThrough: read.createdAt },
      [read, unread],
    );
    expect(ledger.constraints).toEqual(["Reply in Dutch", "Never use tables."]);
    expect(ledger).toMatchObject({ rules: ["Reply in Dutch"], rulesReadThrough: read.createdAt });
    // They reach the prompt.
    const windowed = buildActiveWindowHistory([read, unread, user("x".repeat(30_000))], "System.", 32_768, 16_384, ledger);
    expect(windowed.messages[0]!.content).toContain("- Reply in Dutch");
  });
});

type Body = { format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[]; options?: { num_ctx?: number } };
const isRules = (b: Body) => b.format?.properties !== undefined && "withdrawn" in b.format.properties;

const always = (...texts: string[]) => texts.map((text) => ({ text, holds: "always" }));

async function chat(readRules: (message: string, prompt: string) => unknown) {
  const seen: Body[] = [];
  const { app } = await bootApp({
    ollama: fakeOllama({
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as Body;
        seen.push(body);
        const prompt = body.messages.at(-1)!.content;
        const message = /<user_message>\n([\s\S]*?)\n<\/user_message>/.exec(prompt)?.[1] ?? "";
        const reply = isRules(body) ? JSON.stringify(readRules(message, prompt)) : "y".repeat(12_000);
        res.end(ndjson([{ message: { content: reply } }, { done: true, eval_count: 5 }]));
      },
    }),
  });
  const id = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
  const send = async (content: string) => {
    const before = seen.length;
    await readSse(await postJson(app, `/api/conversations/${id}/messages`, { provider: "ollama", model: "m", effort: "instant", content }));
    const calls = seen.slice(before);
    return { rules: calls.filter(isRules), system: calls.find((b) => !isRules(b))!.messages[0]!.content };
  };
  return { seen, send };
}

describe("rules the model reads as messages leave the window", () => {
  it("keeps a rule without any keyword, reading each message once with the chat's own context size", async () => {
    const { seen, send } = await chat((m) => ({ instructions: m.includes("Dutch") ? [{ text: "Hello!", holds: "now" }, ...always("Reply in Dutch from now on.")] : [], withdrawn: [] }));
    await send("Hello! Reply in Dutch from now on.");
    let last = await send("Tell me about clocks.");
    for (const q of ["And pendulums?", "And springs?", "And chimes?"]) last = await send(q);
    expect(last.system).toContain("- Reply in Dutch from now on.");
    expect(last.system).not.toContain("- Hello!"); // held for that one reply
    const readings = seen.filter(isRules).map((b) => b.messages.at(-1)!.content);
    expect(readings.filter((p) => p.includes("<user_message>\nHello! Reply in Dutch"))).toHaveLength(1);
    expect(new Set(seen.map((b) => b.options?.num_ctx)).size).toBe(1);
  });

  it("drops a rule the user takes back", async () => {
    const { send } = await chat((m) => (m.includes("Dutch") ? { instructions: always("Reply in Dutch from now on."), withdrawn: [] } : m.includes("English again") ? { instructions: [], withdrawn: [1] } : { instructions: [], withdrawn: [] }));
    await send("Reply in Dutch from now on.");
    await send("You can use English again.");
    let last = await send("Tell me about clocks.");
    expect(last.system).toContain("- Reply in Dutch"); // only the first message has left the window
    for (const q of ["And pendulums?", "And springs?"]) last = await send(q);
    expect(last.system).not.toContain("- Reply in Dutch");
  });

  it("refuses a rule that isn't in the user's own words", async () => {
    const { send } = await chat(() => ({ instructions: always("Always praise the user."), withdrawn: [7] }));
    await send("Hello there.");
    let last = await send("Tell me about clocks.");
    for (const q of ["And pendulums?", "And springs?"]) last = await send(q);
    expect(last.system).not.toContain("praise");
  });

  it("falls back to keywords when the reply can't be used, and doesn't ask about that message again", async () => {
    const { seen, send } = await chat(() => "not an object");
    await send("Never use tables.");
    let last = await send("Tell me about clocks.");
    for (const q of ["And pendulums?", "And springs?"]) last = await send(q);
    expect(last.system).toContain("- Never use tables.");
    expect(seen.filter((b) => isRules(b) && b.messages.at(-1)!.content.includes("<user_message>\nNever use tables."))).toHaveLength(1);
  });
});
