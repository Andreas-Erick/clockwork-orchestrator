import { describe, expect, it } from "vitest";
import { bodyOf, findStockPhrases, greetingOf, measureVoice, ownTextOfSentEmail, pickExcerpts, sentences, signOffOf, styleRules, voiceDirective } from "../src/voice.ts";

const EMAIL_1 = `Hi Marcus,

Thanks for the notes. I've gone through them and I think we're close. The only thing I'd change is the colour of the chart, which still looks a bit washed out.

Can we finalise it on Monday? I'll organise the data before then.

Best,
Andreas`;
const EMAIL_2 = `Hi Lena,

Quick one: I can't make Thursday. Monday at 10 works, or Tuesday after lunch. Let me know which suits you.

Best,
Andreas`;
const ESSAY = `Local models are slower than the big hosted ones. That's the honest trade. But they keep your data on your own machine, and for a lot of work that matters more than speed.

I've used them for six months now. Mostly for email and for reading papers, where the speed hardly matters at all.`;

describe("measuring a voice", () => {
  it("splits sentences without breaking on abbreviations inside lines", () => {
    expect(sentences("Hi there. This is fine! Is it? ok")).toEqual(["Hi there.", "This is fine!", "Is it? ok"]);
  });

  it("measures only the body of a message: no greeting line, no closing", () => {
    expect(bodyOf(EMAIL_2)).toBe("Quick one: I can't make Thursday. Monday at 10 works, or Tuesday after lunch. Let me know which suits you.");
    expect(bodyOf(ESSAY)).toBe(ESSAY.trim());
  });

  it("reads greetings and sign-offs as patterns, not names", () => {
    expect(greetingOf(EMAIL_1)).toBe("Hi <name>,");
    expect(greetingOf("Dear Dr. Ortiz,\nI write…")).toBe("Dear <name>,");
    expect(greetingOf("The meeting is moved.")).toBeNull();
    expect(signOffOf(EMAIL_1)).toBe("Best,\nAndreas");
    expect(signOffOf("Ok.\n\nThanks!\nsee you at 5")).toBe("Thanks!"); // not a name line
    expect(signOffOf("Ok.\nCheers\nA")).toBe("Cheers\nA");
  });

  it("measures length, contractions, spelling and habits from the user's own samples", () => {
    const s = measureVoice([EMAIL_1, EMAIL_2, ESSAY]);
    expect(s).toMatchObject({ samples: 3, spelling: "british", greetings: ["Hi <name>,"], signOffs: ["Best,\nAndreas"], usesEmoji: false, exclamationsPer100Sentences: 0 });
    expect(s.contractionsPer100).toBeGreaterThan(3);
    expect(s.avgSentenceWords).toBeGreaterThan(8.5); // ~7.5 if greetings and sign-offs were counted as sentences
    expect(s.avgSentenceWords).toBeLessThan(20);
    expect(measureVoice(["We need to organize the files."]).spelling).toBe("unclear"); // one word is too little evidence
    expect(measureVoice(["We need to organize the color scheme and analyze the behavior.", "I will finalize it."]).spelling).toBe("american");
  });

  it("doesn't mistake common words for a spelling preference", () => {
    expect(measureVoice(["Otherwise the exercise was a surprise; I promise the noise will rise, likewise the size and the prize."]).spelling).toBe("unclear");
  });

  it("turns the measurements into rules and picks short representative excerpts", () => {
    const stats = measureVoice([EMAIL_1, EMAIL_2, ESSAY]);
    const rules = styleRules(stats);
    expect(rules).toContain("Uses contractions freely (I'm, don't, it's).");
    expect(rules).toContain("Uses British spelling.");
    expect(rules).toContain('Opens emails with: "Hi <name>,".');
    expect(rules).toContain('Signs off with: "Best," then "Andreas". Use that name; never a placeholder like [Your Name].');
    expect(rules).toContain("No emoji.");
    const excerpts = pickExcerpts([EMAIL_1, EMAIL_2, ESSAY], stats);
    expect(excerpts.length).toBeGreaterThan(0);
    expect(excerpts.every((e) => e.length >= 120 && e.length <= 600)).toBe(true);
    expect(excerpts.join("").length).toBeLessThanOrEqual(1_400);
  });

  it("builds a directive that shows style without asking to copy content, and bans stock phrasing", () => {
    const stats = measureVoice([EMAIL_1, ESSAY]);
    const d = voiceDirective({ stats, description: "Direct and warm. Short paragraphs.", excerpts: ["An excerpt of their writing that is long enough."] });
    expect(d).toContain("How they write:\nDirect and warm.");
    expect(d).toContain("don't copy the excerpts' content");
    expect(d).toContain("<<<\nAn excerpt of their writing that is long enough.\n>>>");
    expect(d).toMatch(/Never use stock phrasing such as: "delve"/);
  });
});

describe("natural-writing check", () => {
  it("finds stock phrases case-insensitively, with curly apostrophes too", () => {
    expect(findStockPhrases("In Today’s world we Delve into a seamless tapestry.")).toEqual(["delve", "tapestry", "in today's", "seamless"]);
    expect(findStockPhrases("Monday works. Best, A")).toEqual([]);
  });
});

describe("sent email import", () => {
  it("keeps only what the user wrote: no quoted history, forwarded headers or signature", () => {
    const body = "Sounds good, see you then.\n\n--\nAndreas Erick\nPhD candidate\n\nOn Tue, 10 Mar 2026 at 09:14, Marcus <m@example.com> wrote:\n> Shall we meet?\n> Marcus";
    expect(ownTextOfSentEmail(body)).toBe("Sounds good, see you then.");
    expect(ownTextOfSentEmail("Fine by me.\n> quoted line\nThanks!")).toBe("Fine by me.\nThanks!");
    expect(ownTextOfSentEmail("FYI below.\n---------- Forwarded message ---------\nFrom: x")).toBe("FYI below.");
  });
});

describe("voice over the API and in chat", () => {
  const SAMPLE_A = "Hi Lena,\n\nI've had a look and I think it's nearly there. The intro is a bit long, so I'd cut the second paragraph. Otherwise it reads well.\n\nBest,\nAndreas";
  const SAMPLE_B = "Local models are slower than the big hosted ones. That's the honest trade. But they keep your data on your own machine, and for a lot of my work that matters more than speed. I've used them for months now, mostly for email and papers.";

  it("stores samples, measures them, lets a model describe the style, and lets the user edit it", async () => {
    const { bootApp, fakeOllama, getJson, ndjson, postJson } = await import("./harness.ts");
    const prompts: string[] = [];
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          prompts.push((JSON.parse(raw) as { messages: { content: string }[] }).messages.at(-1)!.content);
          res.end(ndjson([{ message: { content: "- Direct, warm, plain words.\n- Short paragraphs." } }, { done: true }]));
        },
      }),
    });
    expect(await getJson(app, "/api/voice")).toEqual({ samples: [], stats: null, rules: [], description: "", ready: false });
    expect((await postJson(app, "/api/voice/samples", { kind: "email", text: "Too short." })).status).toBe(422);
    expect((await postJson(app, "/api/voice/samples", { kind: "email", text: SAMPLE_A })).status).toBe(201);
    const state = (await (await postJson(app, "/api/voice/samples", { kind: "writing", text: SAMPLE_B })).json()) as { samples: unknown[]; rules: string[]; ready: boolean };
    expect(state.samples).toHaveLength(2);
    expect(state.rules).toContain("Uses contractions freely (I'm, don't, it's).");
    expect(state.ready).toBe(false); // under 300 words

    const described = (await (await postJson(app, "/api/voice/describe", { provider: "ollama", model: "m" })).json()) as { description: string };
    expect(described.description).toBe("- Direct, warm, plain words.\n- Short paragraphs.");
    expect(prompts[0]).toMatch(/^Below are samples of one person's writing\. Describe how they write/);
    expect(prompts[0]).toContain("Don't quote the samples");

    const edited = await fetch(`${app.url}/api/voice/description`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ description: "Direct. No fluff." }) });
    expect(((await edited.json()) as { description: string }).description).toBe("Direct. No fluff.");
    expect((await postJson(app, "/api/voice/import-gmail", { max: 5 })).status).toBe(403); // Gmail isn't connected
  });

  it("writes in the user's voice, and rewrites stock phrasing the user didn't use themselves", async () => {
    const { bootApp, fakeOllama, ndjson, postJson, readSse } = await import("./harness.ts");
    type Body = { messages: { role: string; content: string }[] };
    const seen: Body[] = [];
    const replies = ["Let's delve into it: the plan is seamless.", "Here's the plan: it's seamless and simple."];
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          seen.push(JSON.parse(raw) as Body);
          res.end(ndjson([{ message: { content: replies[Math.min(seen.length - 1, 1)] } }, { done: true, eval_count: 5 }]));
        },
      }),
    });
    await postJson(app, "/api/voice/samples", { kind: "email", text: SAMPLE_A });
    const convId = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
    const events = await readSse<{ type: string; status?: string; message?: { content: string; receipt?: { styleCheck?: unknown } } }>(
      await postJson(app, `/api/conversations/${convId}/messages`, { content: "Reply to Lena: is the handover seamless?", provider: "ollama", model: "m", writingMode: "my_voice" }),
    );
    expect(seen[0]!.messages[0]!.content).toContain("Write in the user's own voice");
    expect(seen[0]!.messages[0]!.content).toContain('Opens emails with: "Hi <name>,".');
    expect(seen[1]!.messages.at(-1)!.content).toBe('Your reply uses stock phrasing: "delve". Rewrite it without these phrases, in the same voice and with the same content. Return ONLY the rewritten reply.');
    const done = events.find((e) => e.type === "done")!;
    expect(done.message!.content).toBe(replies[1]);
    expect(done.message!.receipt!.styleCheck).toEqual({ phrasesFound: [], repaired: true, voiceApplied: true });
  });

  it("says so when there are no samples yet, and still checks phrasing", async () => {
    const { bootApp, fakeOllama, ndjson, postJson, readSse } = await import("./harness.ts");
    const { app } = await bootApp({ ollama: fakeOllama({ chat: (_req, _raw, res) => void res.end(ndjson([{ message: { content: "Sure, Monday works." } }, { done: true }])) }) });
    const convId = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
    const events = await readSse<{ type: string; code?: string; message?: { receipt?: { styleCheck?: unknown } } }>(
      await postJson(app, `/api/conversations/${convId}/messages`, { content: "Reply yes", provider: "ollama", model: "m", writingMode: "my_voice" }),
    );
    expect(events.find((e) => e.type === "notice")?.code).toBe("voice_missing");
    expect(events.find((e) => e.type === "done")!.message!.receipt!.styleCheck).toEqual({ phrasesFound: [], repaired: false, voiceApplied: false });
  });

  it("gives email-drafting task workers the voice, and leaves other workers' instructions unchanged", async () => {
    const { buildWorkerSystem } = await import("../src/delegation.ts");
    expect(buildWorkerSystem("C:\\ws", null, "VOICE BLOCK")).toContain("When you write an email draft with gmail_draft, write it in the user's own voice.\nVOICE BLOCK");
    expect(buildWorkerSystem("C:\\ws", null)).not.toContain("gmail_draft");
  });
});
