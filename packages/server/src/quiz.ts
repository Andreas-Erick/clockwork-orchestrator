import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AppError,
  QuizItem,
  REVIEWS_PER_DAY,
  daysBetween,
  localDay,
  nextReview,
  type ChatMessage,
  type ConversationId,
  type Day,
  type MakeQuizBody,
  type QuizEvent,
  type QuizMark,
  type QuizOverview,
} from "@co/core";
import { z } from "zod";
import { extractJson } from "./delegation.ts";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import { splitPassages, type Passage } from "./passages.ts";
import { UNTRUSTED_CONTEXT_NOTE, neutralizeTags } from "./rag.ts";
import type { EngineScheduler } from "./scheduler.ts";
import type { Store } from "./store.ts";

/** Quizzes from a document (ADR-0033): one question per passage, each checked against its passage by code. */
export interface QuizService {
  make(body: z.output<typeof MakeQuizBody>, emit: (ev: QuizEvent) => void, signal: AbortSignal): Promise<void>;
  overview(): QuizOverview;
  /** Questions to answer now: one quiz's due questions, or today's share of all of them. */
  due(deckId?: string): QuizItem[];
  review(itemId: string, mark: QuizMark): void;
  removeItem(id: string): boolean;
  removeDeck(id: string): boolean;
}

const KEEP_ALIVE = "15m";
const CALL_TIMEOUT_MS = 120_000;
const MAX_REPLY_TOKENS = 700;
const MAX_PASSAGE_CHARS = 1_500;
const MIN_PASSAGE_CHARS = 200;
/** Shorter than this, a quote could match almost anywhere by chance. */
const MIN_QUOTE_CHARS = 15;
const WEEK = 7;

const QUIZ_SYSTEM = [
  "You write one quiz question that makes a reader recall something important from a passage: an idea, a cause, a result or a figure, not a detail of the layout.",
  "The question must make sense without the passage: name the subject, and never write 'the passage', 'the text' or 'the author'. It must have one clear answer and must not give that answer away.",
  "`answer`: the correct answer, in a few words or one sentence, using only the passage. `quote`: the sentence of the passage that proves it, copied exactly.",
  "`wrong`: three wrong answers that someone could believe, about as long as the right answer.",
  "Write in the language of the passage. If it holds nothing worth remembering (a contents page, a reference list, a form), return empty strings.",
].join(" ");

const Proposal = z.object({ question: z.string(), answer: z.string(), quote: z.string(), wrong: z.array(z.string()) });
type Proposal = z.infer<typeof Proposal>;
const PROPOSAL_SCHEMA = (() => {
  const s = z.toJSONSchema(Proposal) as Record<string, unknown>;
  delete s["$schema"];
  return s;
})();

/** A letter with the marks that belong to it, or a Korean syllable spelled out in its parts. */
const LETTER = String.raw`[\u1100-\u115F][\u1160-\u11A7][\u11A8-\u11FF]?|\p{L}\p{M}*`;
const KEPT = new RegExp(String.raw`(${LETTER})|[\p{M}\p{N}]|(?<=\d)[.,](?=\d)`, "gu");
/** The last letter or digit of a quote, up to the punctuation that closes the sentence. */
const QUOTE_END = new RegExp(String.raw`^(?:${LETTER}|\p{N})[.!?…)"'”’%]*`, "u");

/**
 * Letters and digits only, with each one's place in the original, so line breaks, hyphens and quote marks from a PDF
 * don't hide a match. A decimal point stays: 1.5 is not 15. Letters are compared in one form, because some files store
 * "é" as an e and an accent, or "fi" as one joined letter.
 */
function squash(text: string): { readonly key: string; readonly at: readonly number[] } {
  let key = "";
  const at: number[] = [];
  for (const m of text.matchAll(KEPT)) {
    const c = (m[1] ? m[1].normalize("NFKC") : m[0]).toLowerCase();
    key += c;
    for (let i = 0; i < c.length; i++) at.push(m.index);
  }
  return { key, at };
}
const keyOf = (text: string) => squash(text).key;

/** The passage's own words for a quote, or null when the passage doesn't contain it. */
export function findQuote(passage: string, quote: string): string | null {
  const wanted = keyOf(quote);
  if (wanted.length < MIN_QUOTE_CHARS) return null;
  const { key, at } = squash(passage);
  const start = key.indexOf(wanted);
  if (start < 0) return null;
  const end = at[start + wanted.length - 1]!;
  const tail = QUOTE_END.exec(passage.slice(end))?.[0].length ?? 1;
  return passage.slice(at[start]!, end + tail).replace(/\s+/g, " ").trim();
}

export interface CheckedQuestion {
  readonly question: string;
  readonly answer: string;
  readonly quote: string;
  readonly page: number | null;
  readonly wrong: readonly string[];
}

/** Models add this although they are told not to, and it means nothing days later. */
const ACCORDING_TO = /,?\s*\b(?:according to|based on|as (?:stated|described|mentioned) in) (?:the|this) (?:passage|text|excerpt)\b,?/gi;

/** The question as it can be kept, or null when it fails a check the user would otherwise have to make. */
export function checkQuestion(p: Proposal, passage: Passage, asked: ReadonlySet<string>): CheckedQuestion | null {
  const cleaned = p.question.replace(ACCORDING_TO, "").trim();
  const question = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  const answer = p.answer.trim();
  const answerKey = keyOf(answer);
  const questionKey = keyOf(question);
  if (!questionKey || !answerKey || question.length > 500 || answer.length > 800 || asked.has(questionKey)) return null;
  // Short answers ("yes", "5") can sit inside a longer word of a fair question.
  if (answerKey.length >= 4 && questionKey.includes(answerKey)) return null;
  const quote = findQuote(passage.text, p.quote);
  if (!quote) return null;
  const seen = new Set([answerKey]);
  const wrong = p.wrong.map((w) => w.trim()).filter((w) => {
    const key = keyOf(w);
    if (!key || w.length > 400 || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { question, answer, quote, page: passage.page, wrong: wrong.length >= 2 ? wrong.slice(0, 3) : [] };
}

/** Passages with enough running text, in the order to try them: spread over the whole document first, then the gaps. */
export function passagesToAsk(content: string, wanted: number): Passage[] {
  // A short document is cut finer, so it still has a passage per question.
  const size = Math.max(400, Math.min(MAX_PASSAGE_CHARS, Math.ceil(content.length / wanted)));
  const all = splitPassages(content, size).filter((p) => p.text.length >= MIN_PASSAGE_CHARS && (p.text.match(/\p{L}/gu)?.length ?? 0) >= p.text.length * 0.6);
  const spread = new Set(Array.from({ length: Math.min(wanted, all.length) }, (_, i) => Math.floor(((i + 0.5) * all.length) / Math.min(wanted, all.length))));
  return [...[...spread].map((i) => all[i]!), ...all.filter((_, i) => !spread.has(i))];
}

const ItemRow = z.object({
  id: z.string(),
  deck_id: z.string(),
  title: z.string(),
  question: z.string(),
  answer: z.string(),
  quote: z.string(),
  page: z.number().nullable(),
  wrong_json: z.string(),
});
const ReviewRow = z.object({ stage: z.number(), due_on: z.string().nullable(), last_on: z.string().nullable(), until: z.string().nullable() });

function rowToItem(raw: unknown): QuizItem | null {
  const row = ItemRow.safeParse(raw);
  if (!row.success) return null;
  const { deck_id, title, wrong_json, ...rest } = row.data;
  const item = QuizItem.safeParse({ ...rest, deckId: deck_id, deckTitle: title, wrong: JSON.parse(wrong_json) });
  return item.success ? item.data : null;
}

export function createQuizService(deps: { db: DatabaseSync; store: Pick<Store, "getDocument">; engines: EnginesService; scheduler: EngineScheduler; log: Logger; now?: () => Date }): QuizService {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const today = (): Day => localDay(now());
  const ITEM = "SELECT i.id, i.deck_id, d.title, i.question, i.answer, i.quote, i.page, i.wrong_json FROM quiz_items i JOIN quiz_decks d ON d.id = i.deck_id";
  const stmt = {
    insertDeck: db.prepare("INSERT INTO quiz_decks (id, title, until, created_at) VALUES (?, ?, ?, ?)"),
    insertItem: db.prepare("INSERT INTO quiz_items (id, deck_id, position, question, answer, quote, page, wrong_json, stage, due_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)"),
    decks: db.prepare(
      `SELECT d.id, d.title, d.until, d.created_at AS createdAt, COUNT(i.id) AS questions,
              COALESCE(SUM(i.due_on <= ?), 0) AS due, MIN(i.due_on) AS nextDue
       FROM quiz_decks d LEFT JOIN quiz_items i ON i.deck_id = d.id GROUP BY d.id ORDER BY d.created_at DESC, d.id LIMIT 200`,
    ),
    dueCount: db.prepare("SELECT COUNT(*) AS n FROM quiz_items WHERE due_on <= ?"),
    dueAll: db.prepare(`${ITEM} WHERE i.due_on <= ? ORDER BY i.due_on, d.created_at, i.position LIMIT ?`),
    dueDeck: db.prepare(`${ITEM} WHERE i.due_on <= ? AND i.deck_id = ? ORDER BY i.due_on, i.position LIMIT 100`),
    // The first answer to a question isn't a repeat, so it doesn't use up the day's limit.
    repeatsOn: db.prepare("SELECT COUNT(*) AS n FROM quiz_reviews WHERE reviewed_on = ? AND gap_days IS NOT NULL"),
    afterAWeek: db.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(mark = 'knew'), 0) AS knew FROM quiz_reviews WHERE gap_days >= ?"),
    state: db.prepare("SELECT i.stage, i.due_on, i.last_on, d.until FROM quiz_items i JOIN quiz_decks d ON d.id = i.deck_id WHERE i.id = ?"),
    plan: db.prepare("UPDATE quiz_items SET stage = ?, due_on = ?, last_on = ? WHERE id = ?"),
    insertReview: db.prepare("INSERT INTO quiz_reviews (item_id, mark, reviewed_on, gap_days) VALUES (?, ?, ?, ?)"),
    removeItem: db.prepare("DELETE FROM quiz_items WHERE id = ?"),
    removeDeck: db.prepare("DELETE FROM quiz_decks WHERE id = ?"),
  };
  const count = (raw: unknown) => z.object({ n: z.number() }).parse(raw).n;
  const inTransaction = (work: () => void) => {
    db.exec("BEGIN");
    try {
      work();
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  };
  const share = () => {
    const due = count(stmt.dueCount.get(today()));
    const now = Math.min(due, Math.max(0, REVIEWS_PER_DAY - count(stmt.repeatsOn.get(today()))));
    return { today: now, later: due - now };
  };

  return {
    async make(body, emit, signal) {
      const provider = deps.engines.provider(body.provider);
      if (!provider) throw new AppError("validation_failed", `Unknown engine "${body.provider}".`);
      if (body.until && body.until <= today()) throw new AppError("validation_failed", "Choose a day after today, or leave the date empty.");
      const doc = "conversationId" in body.document ? deps.store.getDocument(body.document.conversationId as ConversationId) : body.document;
      if (!doc) throw new AppError("not_found", "That chat has no document any more. Open the file here instead.");
      const wanted = body.questions;
      const passages = passagesToAsk(doc.content, wanted);
      if (passages.length === 0) throw new AppError("validation_failed", "There isn't enough running text in this document to ask about.");

      const caps = provider.capabilities(body.model);
      const asked = new Set<string>();
      const made: CheckedQuestion[] = [];
      let unreadable = 0;
      let engineStopped = false;
      // Twice as many tries as questions: some passages hold nothing to ask, and some proposals fail the check.
      for (const passage of passages.slice(0, wanted * 2)) {
        if (made.length >= wanted) break;
        emit({ type: "progress", made: made.length, wanted });
        const messages: ChatMessage[] = [
          { role: "system", content: QUIZ_SYSTEM },
          { role: "user", content: `${UNTRUSTED_CONTEXT_NOTE}<source_passage>\n${neutralizeTags(passage.text)}\n</source_passage>\n\nWrite the question.` },
        ];
        const reply = deps.scheduler.enqueue(
          body.provider,
          body.model,
          async () => {
            const callSignal = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
            let text = "";
            for await (const ev of provider.chat(
              {
                model: body.model,
                messages,
                keepAlive: KEEP_ALIVE,
                // The size chat uses: another one would make Ollama load the model again.
                numCtx: deps.engines.defaultNumCtx(body.provider, body.model),
                maxTokens: MAX_REPLY_TOKENS,
                format: PROPOSAL_SCHEMA,
                temperature: 0,
                ...(caps.thinking ? { think: false } : {}),
              },
              callSignal,
            )) {
              if (ev.type === "text") text += ev.delta;
            }
            return text;
          },
          { signal },
        );
        let raw: string;
        try {
          raw = await reply;
        } catch (err) {
          // Questions already checked are worth keeping when the model fails on a later one.
          if (signal.aborted || made.length === 0) throw err;
          deps.log.warn("quiz_engine_stopped", { made: made.length, wanted, err });
          engineStopped = true;
          break;
        }
        let proposal: Proposal;
        try {
          proposal = Proposal.parse(extractJson(raw));
        } catch {
          unreadable++;
          continue;
        }
        const question = checkQuestion(proposal, passage, asked);
        if (!question) continue;
        asked.add(keyOf(question.question));
        made.push(question);
      }
      deps.log.info("quiz_made", { wanted, made: made.length, passages: passages.length, unreadable });
      signal.throwIfAborted();
      if (made.length === 0) throw new AppError("engine_error", "None of the questions this model wrote could be matched to the document, so none were kept. Try a larger model.");

      const deckId = randomUUID();
      const start = today();
      inTransaction(() => {
        stmt.insertDeck.run(deckId, doc.name.slice(0, 200), body.until ?? null, now().toISOString());
        for (const [i, q] of made.entries()) stmt.insertItem.run(randomUUID(), deckId, i, q.question, q.answer, q.quote, q.page, JSON.stringify(q.wrong), start);
      });
      emit({ type: "done", deckId, made: made.length, wanted, ...(engineStopped ? { engineStopped } : {}) });
    },

    overview: () => ({
      decks: stmt.decks.all(today()) as unknown as QuizOverview["decks"],
      ...share(),
      afterAWeek: z.object({ knew: z.number(), total: z.number() }).parse(stmt.afterAWeek.get(WEEK)),
    }),

    due: (deckId) => (deckId ? stmt.dueDeck.all(today(), deckId) : stmt.dueAll.all(today(), share().today)).flatMap((r) => rowToItem(r) ?? []),

    review(itemId, mark) {
      const row = ReviewRow.safeParse(stmt.state.get(itemId));
      if (!row.success) throw new AppError("not_found", "That question was removed.");
      const { stage, due_on, last_on, until } = row.data;
      const day = today();
      if (due_on === null || due_on > day) throw new AppError("conflict", "You already marked this question today.");
      const next = nextReview(stage, mark, day, until);
      inTransaction(() => {
        stmt.plan.run(next.stage, next.dueOn, day, itemId);
        stmt.insertReview.run(itemId, mark, day, last_on === null ? null : daysBetween(last_on, day));
      });
    },

    removeItem: (id) => Number(stmt.removeItem.run(id).changes) > 0,
    removeDeck: (id) => Number(stmt.removeDeck.run(id).changes) > 0,
  };
}
