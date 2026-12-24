import { describe, expect, it } from "vitest";
import type { QuizEvent, QuizItem, QuizOverview } from "@co/core";
import type { App } from "../src/app.ts";
import { checkQuestion, findQuote, passagesToAsk } from "../src/quiz.ts";
import { bootApp, fakeOllama, getJson, ndjson, postJson, readSse } from "./harness.ts";

const passage = { index: 0, page: 4, text: "Recall rose from 6.1% to 7.4% after spaced prac-\ntice. The “control” group\nstayed level." };
const good = { question: "How far did recall rise with spacing?", answer: "To 7.4%", quote: "Recall rose from 6.1% to 7.4% after spaced practice.", wrong: ["To 9%", "to 9 %", "To 5.2%", "To 7.4 %"] };

describe("checking a question against its passage", () => {
  it("shows the document's own words, across line breaks, hyphens and quote marks", () => {
    expect(findQuote(passage.text, 'the "control" group stayed level')).toBe("The “control” group stayed level.");
    expect(findQuote(passage.text, good.quote)).toBe("Recall rose from 6.1% to 7.4% after spaced prac- tice.");
  });
  it("finds nothing for a changed figure, an invented sentence or a scrap", () => {
    expect(findQuote(passage.text, "Recall rose from 61% to 74% after spaced practice.")).toBeNull();
    expect(findQuote(passage.text, "Recall fell sharply after spaced practice.")).toBeNull();
    expect(findQuote(passage.text, "Recall rose")).toBeNull();
    expect(findQuote(passage.text, "")).toBeNull();
  });
  it("matches accents and joined letters however the document stores them", () => {
    const text = "Le café fermé où l’élève étudiait était déjà éclairé.";
    expect(findQuote(text.normalize("NFD"), text)).toBe(text.normalize("NFD"));
    expect(findQuote(text, text.normalize("NFD"))).toBe(text);
    expect(findQuote("The ﬁrst ofﬁce opened in the harbour.", "The first office opened in the harbour.")).toBe("The ﬁrst ofﬁce opened in the harbour.");
    const korean = "서울의 첫 번째 도서관은 강가에 문을 열었습니다.";
    expect(findQuote(korean.normalize("NFD"), korean)).toBe(korean.normalize("NFD"));
    expect(findQuote("The dose was 10² units for each patient.", "The dose was 102 units for each patient.")).toBeNull();
  });
  it("keeps the page and drops wrong answers that repeat or are right", () => {
    expect(checkQuestion(good, passage, new Set())).toMatchObject({ page: 4, wrong: ["To 9%", "To 5.2%"] });
    expect(checkQuestion({ ...good, wrong: ["To 9%"] }, passage, new Set())?.wrong).toEqual([]);
  });
  it.each([
    ["an empty question", { question: " " }],
    ["an empty answer", { answer: "" }],
    ["a quote that isn't there", { quote: "Something else entirely was found." }],
    ["a question that gives the answer away", { question: "Did the control group stay level?", answer: "Stay level" }],
  ])("drops %s", (_, over) => expect(checkQuestion({ ...good, ...over }, passage, new Set())).toBeNull());
  it("takes out wording that only makes sense next to the passage", () => {
    const ask = (question: string) => checkQuestion({ ...good, question }, passage, new Set())?.question;
    expect(ask("How far did recall rise, according to the passage?")).toBe("How far did recall rise?");
    expect(ask("According to this text, how far did recall rise?")).toBe("How far did recall rise?");
    expect(ask("How far did recall rise according to the study?")).toBe("How far did recall rise according to the study?");
  });
  it("drops a question already asked", () => expect(checkQuestion(good, passage, new Set(["howfardidrecallrisewithspacing"]))).toBeNull());
});

describe("choosing passages", () => {
  const page = (n: number) => `[page ${n}]\n${`Sentence ${n} explains one thing in plain words. `.repeat(30)}`;
  it("spreads the first tries over the whole document", () => {
    const pages = passagesToAsk(Array.from({ length: 40 }, (_, i) => page(i + 1)).join("\n\n"), 4).slice(0, 4).map((p) => p.page!);
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    expect(pages[0]).toBeLessThan(10);
    expect(pages[3]).toBeGreaterThan(30);
  });
  it("cuts a short document finer, and skips tables of figures", () => {
    expect(passagesToAsk(page(1), 3).length).toBeGreaterThanOrEqual(3);
    expect(passagesToAsk("12.5 17.8 99.1 | ".repeat(60), 3)).toEqual([]);
    expect(passagesToAsk("Too short.", 3)).toEqual([]);
  });
});

/** Answers each passage with a question about its own first sentence. */
async function boot(over: (n: number) => object | string | null = () => ({})) {
  const clock = { now: new Date(2026, 0, 10, 9) };
  let calls = 0;
  const { app } = await bootApp({
    host: { scheduleClock: () => clock.now },
    ollama: fakeOllama({
      chat: (_req, raw, res) => {
        const text = (JSON.parse(raw) as { messages: { content: string }[] }).messages.at(-1)!.content;
        const topic = /Topic (\w+) means/.exec(text)?.[1] ?? "none";
        const custom = over(calls++);
        if (custom === null) return void res.writeHead(500).end(JSON.stringify({ error: "the model runner stopped" }));
        const reply = typeof custom === "string" ? custom : JSON.stringify({ question: `What does ${topic} mean?`, answer: `Meaning of ${topic}`, quote: `Topic ${topic} means the number ${topic} thing`, wrong: ["One", "Two", "Three"], ...custom });
        res.end(ndjson([{ message: { content: reply } }, { done: true, eval_count: 9 }]));
      },
    }),
  });
  const make = (body: object = {}) => postJson(app, "/api/quizzes", { document: { name: "notes.pdf", content: DOC }, provider: "ollama", model: "m", questions: 3, ...body }).then((r) => readSse<QuizEvent>(r));
  return { app, clock, make, calls: () => calls };
}
const NAMES = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];
const DOC = NAMES.map((n, i) => `[page ${i + 1}]\nTopic ${n} means the number ${n} thing. ${"More words follow here to fill the page. ".repeat(12)}`).join("\n\n");
const overview = (app: App) => getJson<QuizOverview>(app, "/api/quizzes");
const due = async (app: App, deck?: string) => (await getJson<{ items: QuizItem[] }>(app, `/api/quizzes/due${deck ? `?deck=${deck}` : ""}`)).items;
const mark = (app: App, item: QuizItem, m = "knew") => postJson(app, `/api/quizzes/items/${item.id}/review`, { mark: m });

describe("a quiz", () => {
  it("is made from the document, answered, and comes back on the right day", async () => {
    const { app, clock, make } = await boot();
    const done = (await make()).at(-1)!;
    expect(done).toMatchObject({ type: "done", made: 3, wanted: 3 });
    const items = await due(app);
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ deckTitle: "notes.pdf", page: expect.any(Number), quote: expect.stringMatching(/^Topic \w+ means/) });

    expect((await mark(app, items[0]!)).status).toBe(204);
    expect((await mark(app, items[0]!)).status).toBe(409); // a double click
    await mark(app, items[1]!, "missed");
    expect(await due(app)).toHaveLength(1);

    clock.now = new Date(2026, 0, 11, 9);
    expect(await due(app)).toHaveLength(3);
    for (const i of await due(app)) await mark(app, i);
    expect((await overview(app)).decks[0]).toMatchObject({ questions: 3, due: 0, nextDue: "2026-01-12" });
    expect((await overview(app)).afterAWeek).toEqual({ knew: 0, total: 0 });

    clock.now = new Date(2026, 0, 25, 9);
    const late = await due(app);
    await mark(app, late[0]!);
    await mark(app, late[1]!, "partly");
    expect((await overview(app)).afterAWeek).toEqual({ knew: 1, total: 2 });
  });

  it("keeps trying other passages when a question fails its check, and says how many it made", async () => {
    const { make } = await boot((n) => (n === 0 ? "no json" : n === 1 ? { quote: "This sentence is nowhere in there." } : {}));
    expect((await make()).at(-1)).toMatchObject({ type: "done", made: 3, wanted: 3 });
    const never = await boot(() => ({ quote: "This sentence is nowhere in there." }));
    expect((await never.make()).at(-1)).toMatchObject({ type: "error", code: "engine_error" });
    expect(never.calls()).toBe(6);
    expect((await overview(never.app)).decks).toEqual([]);
  });

  it("keeps the questions it has when the model stops answering", async () => {
    const { app, make } = await boot((n) => (n === 2 ? null : {}));
    expect((await make()).at(-1)).toMatchObject({ type: "done", made: 2, wanted: 3, engineStopped: true });
    expect(await due(app)).toHaveLength(2);
    const never = await boot(() => null);
    expect((await never.make()).at(-1)).toMatchObject({ type: "error", message: expect.stringContaining("runner stopped") });
    expect((await overview(never.app)).decks).toEqual([]);
  });

  it("uses the document of a chat, and says when there is none", async () => {
    const { app, make } = await boot();
    const id = app.store.createConversation("c").id;
    expect((await make({ document: { conversationId: id } })).at(-1)).toMatchObject({ type: "error", code: "not_found" });
    app.store.setDocument(id, { name: "chat.txt", content: DOC });
    expect((await make({ document: { conversationId: id } })).at(-1)).toMatchObject({ type: "done", made: 3 });
    expect((await overview(app)).decks[0]?.title).toBe("chat.txt");
  });

  it("ends on the day it is needed, and refuses a day that has passed", async () => {
    const { app, clock, make } = await boot();
    expect((await make({ until: "2026-01-10" })).at(-1)).toMatchObject({ type: "error", code: "validation_failed" });
    await make({ until: "2026-01-12" });
    for (const day of [10, 11, 12]) {
      clock.now = new Date(2026, 0, day, 9);
      for (const i of await due(app)) await mark(app, i);
    }
    expect((await overview(app)).decks[0]).toMatchObject({ due: 0, nextDue: null });
  });

  it("limits repeats a day, but not a quiz the user opens", async () => {
    const { app, clock, make } = await boot();
    for (let i = 0; i < 8; i++) await make();
    for (const d of (await overview(app)).decks) for (const i of await due(app, d.id)) await mark(app, i);
    clock.now = new Date(2026, 0, 11, 9);
    expect(await overview(app)).toMatchObject({ today: 20, later: 4 });
    for (const i of await due(app)) await mark(app, i);
    expect(await overview(app)).toMatchObject({ today: 0, later: 4 });
    expect(await due(app)).toEqual([]);
    const left = (await overview(app)).decks.find((d) => d.due > 0)!;
    expect(await due(app, left.id)).toHaveLength(left.due);
  });

  it("can lose a bad question or go as a whole, with its history", async () => {
    const { app, make } = await boot();
    await make();
    const [first, second] = await due(app);
    await mark(app, first!);
    await mark(app, second!);
    const del = (path: string) => fetch(`${app.url}/api/quizzes/${path}`, { method: "DELETE" }).then((r) => r.status);
    expect([await del(`items/${first!.id}`), await del(`items/${first!.id}`)]).toEqual([204, 404]);
    expect((await mark(app, first!)).status).toBe(404);
    expect((await overview(app)).decks[0]?.questions).toBe(2);
    expect(await del(first!.deckId)).toBe(204);
    const rows = app.store.database.prepare("SELECT (SELECT COUNT(*) FROM quiz_items) + (SELECT COUNT(*) FROM quiz_reviews) AS n").get() as { n: number };
    expect(rows.n).toBe(0);
  });
});

describe("quiz", () => {
  it("counts an answer exactly seven days later as after a week", async () => {
    const { app, clock, make } = await boot();
    await make();
    for (const day of [10, 11, 14, 21]) {
      clock.now = new Date(2026, 0, day, 9);
      for (const i of await due(app)) await mark(app, i);
    }
    expect((await overview(app)).afterAWeek).toEqual({ knew: 3, total: 3 });
  });

  it("doesn't let first answers use up the day's repeats", async () => {
    const { app, clock, make } = await boot();
    for (let i = 0; i < 8; i++) await make();
    for (const d of (await overview(app)).decks) for (const i of await due(app, d.id)) await mark(app, i);
    clock.now = new Date(2026, 0, 11, 9);
    await make();
    const fresh = (await overview(app)).decks[0]!;
    for (const i of await due(app, fresh.id)) await mark(app, i);
    expect(await overview(app)).toMatchObject({ today: 20, later: 4 });
  });

  it("saves nothing when the user stops it", async () => {
    const stop = new AbortController();
    const { app } = await boot((n) => (n === 1 ? (stop.abort(), {}) : {}));
    const res = postJson(app, "/api/quizzes", { document: { name: "notes.pdf", content: DOC }, provider: "ollama", model: "m", questions: 3 }, { signal: stop.signal });
    await expect(res.then((r) => r.text())).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 200));
    expect((await overview(app)).decks).toEqual([]);
  });
});
