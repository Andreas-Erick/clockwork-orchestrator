import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { MIN_LABELS_FOR_WORDS, TriageEntry, labelChangeKey, pairedDifference, type LabelChange, type TriageAccuracy, type TriageReply, type UsualLabels } from "@co/core";
import type { GmailSummary } from "./gmail.ts";
import { trainWordModel, type WordCounts, type WordModel } from "./word-model.ts";

type Email = Pick<GmailSummary, "id" | "threadId" | "from" | "subject" | "snippet">;

/** The user's own label decisions, and what they suggest for the next email (ADR-0028). */
export interface TriageService {
  /** Keeps what the user decided for one email. Deciding again about the same email replaces it. */
  record(account: string, email: Email, proposed: LabelChange, chosen: LabelChange): void;
  /** What the user usually does with an email like this; null when there is nothing to go by. */
  usual(account: string, email: Email): Omit<UsualLabels, "differs"> | null;
  list(): TriageReply;
  remove(id: string): boolean;
  removeAll(): void;
  removeAccount(account: string): void;
}

/** One earlier decision could be an exception; two that agree are a habit. */
const MIN_FROM_SENDER = 2;
const MIN_PROBABILITY = 0.6;
const MAX_WORDS_PER_EMAIL = 80;
const LISTED = 200;
/** The newest decisions are the ones that still describe the user. */
const CONSIDERED = 3_000;

const Row = z.object({ id: z.string(), message_id: z.string(), thread_id: z.string(), account: z.string(), sender: z.string(), words_json: z.string(), proposed: z.string(), chosen: z.string(), created_at: z.string() });
type Decision = z.infer<typeof Row> & { readonly words: WordCounts };

export function senderOf(from: string): string {
  return (/<([^<>\s]+@[^<>\s]+)>/.exec(from)?.[1] ?? /[^\s<>,;"']+@[^\s<>,;"']+/.exec(from)?.[0] ?? "").toLowerCase();
}

/** How often each word appears in the subject and snippet. The text itself isn't kept. */
export function wordCounts(email: Pick<Email, "from" | "subject" | "snippet">): Record<string, number> {
  const counts: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const w of `${email.subject} ${email.snippet}`.toLowerCase().match(/[\p{L}\p{M}]{3,}/gu)?.slice(0, MAX_WORDS_PER_EMAIL) ?? []) counts[w] = (counts[w] ?? 0) + 1;
  const sender = senderOf(email.from);
  if (sender) {
    counts[`from:${sender}`] = 1;
    counts[`at:${sender.split("@")[1]}`] = 1;
  }
  return counts;
}

const usualOfSender = (decisions: readonly Pick<Decision, "chosen">[]): string | null =>
  decisions.length >= MIN_FROM_SENDER && decisions.every((d) => d.chosen === decisions[0]!.chosen) ? decisions[0]!.chosen : null;

const mostCommon = (xs: readonly string[]): string => {
  const n = new Map<string, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
};

const archives = (change: string) => change.split(" · ").some((c) => c.toUpperCase() === "-INBOX");

/** Older 80% to learn from, newest 20% to test on, with a conversation never on both sides. Oldest first. */
export function measureTriage(decisions: readonly Pick<Decision, "thread_id" | "account" | "sender" | "words" | "proposed" | "chosen">[]): TriageAccuracy | null {
  if (decisions.length < MIN_LABELS_FOR_WORDS) return null;
  const newest = decisions.slice(Math.floor(decisions.length * 0.8));
  const tested = new Set(newest.map((d) => `${d.account}\n${d.thread_id}`));
  const older = decisions.slice(0, Math.floor(decisions.length * 0.8)).filter((d) => !tested.has(`${d.account}\n${d.thread_id}`));
  if (older.length === 0) return null;
  const model = trainWordModel(older.map((d) => ({ words: d.words, label: d.chosen })));
  const fallback = mostCommon(older.map((d) => d.chosen));
  const bySender = new Map<string, typeof older>();
  for (const d of older) bySender.set(`${d.account}\n${d.sender}`, [...(bySender.get(`${d.account}\n${d.sender}`) ?? []), d]);
  const results = newest.map((d) => {
    const words = model.predict(d.words).label;
    return {
      proposal: Number(d.proposed === d.chosen),
      sender: Number((usualOfSender(bySender.get(`${d.account}\n${d.sender}`) ?? []) ?? fallback) === d.chosen),
      words: Number(words === d.chosen),
      wronglyArchived: archives(words) && !archives(d.chosen),
    };
  });
  const share = (pick: (r: (typeof results)[number]) => number) => results.reduce((s, r) => s + pick(r), 0) / results.length;
  return {
    tested: results.length,
    proposals: share((r) => r.proposal),
    senders: share((r) => r.sender),
    words: share((r) => r.words),
    wordsWronglyArchived: results.filter((r) => r.wronglyArchived).length,
    wordsUsed: pairedDifference(results.map((r) => ({ a: [r.sender], b: [r.words] })))?.outcome === "better",
  };
}

export function createTriageService(db: DatabaseSync, now: () => Date = () => new Date()): TriageService {
  const stmt = {
    upsert: db.prepare(
      `INSERT INTO triage_labels (id, message_id, thread_id, account, sender, words_json, proposed, chosen, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account, message_id) DO UPDATE SET proposed = excluded.proposed, chosen = excluded.chosen, created_at = excluded.created_at`,
    ),
    sender: db.prepare("SELECT chosen FROM triage_labels WHERE account = ? AND sender = ?"),
    newest: db.prepare("SELECT * FROM triage_labels ORDER BY created_at DESC, id LIMIT ?"),
    count: db.prepare("SELECT COUNT(*) AS n FROM triage_labels"),
    remove: db.prepare("DELETE FROM triage_labels WHERE id = ?"),
    removeAll: db.prepare("DELETE FROM triage_labels"),
    removeAccount: db.prepare("DELETE FROM triage_labels WHERE account = ?"),
  };
  /** Trained on demand and dropped whenever a decision is added or deleted. */
  let learned: { readonly accuracy: TriageAccuracy | null; readonly model: WordModel | null } | null = null;

  const read = (limit: number): Decision[] =>
    (stmt.newest.all(limit) as unknown[]).flatMap((raw) => {
      const row = Row.safeParse(raw);
      if (!row.success) return [];
      const words = z.record(z.string(), z.number()).safeParse(JSON.parse(row.data.words_json));
      return words.success ? [{ ...row.data, words: words.data }] : [];
    });

  function learn(): NonNullable<typeof learned> {
    if (learned) return learned;
    const enough = Number((stmt.count.get() as { n: number }).n) >= MIN_LABELS_FOR_WORDS;
    const decisions = enough ? read(CONSIDERED).reverse() : [];
    const accuracy = measureTriage(decisions);
    learned = { accuracy, model: accuracy?.wordsUsed ? trainWordModel(decisions.map((d) => ({ words: d.words, label: d.chosen }))) : null };
    return learned;
  }

  return {
    record(account, email, proposed, chosen) {
      const sender = senderOf(email.from);
      if (!sender) return;
      stmt.upsert.run(randomUUID(), email.id, email.threadId, account.toLowerCase(), sender, JSON.stringify(wordCounts(email)), labelChangeKey(proposed), labelChangeKey(chosen), now().toISOString());
      learned = null;
    },

    usual(account, email) {
      const before = stmt.sender.all(account.toLowerCase(), senderOf(email.from)) as { chosen: string }[];
      const bySender = usualOfSender(before);
      if (bySender !== null) return { id: email.id, change: bySender, basis: "sender", times: before.length };
      const guess = learn().model?.predict(wordCounts(email));
      return guess && guess.probability >= MIN_PROBABILITY ? { id: email.id, change: guess.label, basis: "words", times: 0 } : null;
    },

    list: () => ({
      entries: read(LISTED).flatMap((d) => {
        const e = TriageEntry.safeParse({ id: d.id, account: d.account, sender: d.sender, proposed: d.proposed, chosen: d.chosen, createdAt: d.created_at });
        return e.success ? [e.data] : [];
      }),
      total: Number((stmt.count.get() as { n: number }).n),
      accuracy: learn().accuracy,
    }),
    remove(id) {
      learned = null;
      return Number(stmt.remove.run(id).changes) > 0;
    },
    removeAll() {
      learned = null;
      stmt.removeAll.run();
    },
    removeAccount(account) {
      learned = null;
      stmt.removeAccount.run(account.toLowerCase());
    },
  };
}
