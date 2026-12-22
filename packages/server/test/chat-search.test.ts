import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, openStore } from "../src/store.ts";
import { tempDir } from "./harness.ts";

function setup() {
  const store = openStore(":memory:");
  const chat = (title: string, ...lines: string[]) => {
    const c = store.createConversation(title);
    const ids = lines.map((content, i) => store.insertMessage({ conversationId: c.id, role: i % 2 ? "assistant" : "user", content, status: "complete", provider: "ollama", model: "m" }).id);
    return { id: c.id, ids };
  };
  const found = (q: string) => store.searchConversations(q).map((h) => h.conversation.id);
  return { store, chat, found };
}

describe("search in old chats", () => {
  it("finds what was said, says where, and shows the matching words", () => {
    const { store, chat } = setup();
    const heating = chat("Landlord", "What does the lease say about heating?", "Clause 12 says the landlord repairs the boiler within 48 hours.");
    chat("Dinner", "Split the bill");
    const [hit, ...rest] = store.searchConversations("boiler repairs");
    expect(rest).toEqual([]);
    expect(hit!.conversation.id).toBe(heating.id);
    expect(hit!.message).toMatchObject({ id: heating.ids[1], role: "assistant" });
    expect(hit!.message!.snippet.filter((p) => p.hit).map((p) => p.text)).toEqual(["repairs", "boiler"]);
    store.close();
  });

  it("needs every word, ignores case and accents, accepts the start of a word, and survives any punctuation", () => {
    const { store, chat, found } = setup();
    const cafe = chat("Plans", "The Café opens at nine");
    expect(found("cafe NINE")).toEqual([cafe.id]);
    expect(found("caf")).toEqual([cafe.id]);
    expect(found("cafe ten")).toEqual([]);
    for (const q of ['"', "cafe\" OR *", "NEAR(", "-", "content:cafe", "café*"]) expect(() => found(q)).not.toThrow();
    store.close();
  });

  it.each(["회의", "データ", "ガイド", "हिन्दी", "йогурт", "ёлка", "ελλάδα", "مُحَمَّد", "Việt", "Ødegård"])("finds %s", (word) => {
    const { store, chat, found } = setup();
    const c = chat("Chat", `x ${word} y`);
    expect(found(word)).toEqual([c.id]);
    store.close();
  });

  it("puts chats named for it first", () => {
    const { store, chat, found } = setup();
    const said = chat("Something else", "budget budget budget");
    const named = chat("Budget 2026", "Hello");
    expect(found("budget")).toEqual([named.id, said.id]);
    store.close();
  });

  it("follows edits and streaming, and forgets a deleted chat", () => {
    const { store, chat, found } = setup();
    const c = chat("Chat", "Question");
    const reply = store.insertMessage({ conversationId: c.id, role: "assistant", content: "", status: "streaming", provider: "ollama", model: "m" });
    store.updateMessage(reply.id, { content: "half of zeppelin" });
    expect(found("zeppelin")).toEqual([]); // not until it's finished
    store.updateMessage(reply.id, { content: "a whole zeppelin", status: "complete" });
    expect(found("zeppelin")).toEqual([c.id]);
    store.deleteConversation(c.id);
    expect(found("zeppelin")).toEqual([]);
    expect(store.database.prepare("SELECT COUNT(*) AS n FROM messages_fts").get()).toEqual({ n: 0 });
    store.close();
  });

  it("covers chats written before the search existed", () => {
    const file = path.join(tempDir("co-old-db-"), "old.db");
    const db = new DatabaseSync(file);
    db.exec("BEGIN"); // one disk write, not one per statement: slow disks took half a minute
    db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version < 20)) {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations VALUES (?, 'x')").run(m.version);
    }
    const at = "2026-12-01T08:00:00.000Z";
    db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, 'Old', ?, ?)").run("6f1f7f1e-0000-4000-8000-000000000001", at, at);
    db.prepare("INSERT INTO messages (id, conversation_id, seq, role, content, status, created_at) VALUES (?, ?, 1, 'user', 'about pomegranates', 'complete', ?)").run("6f1f7f1e-0000-4000-8000-000000000002", "6f1f7f1e-0000-4000-8000-000000000001", at);
    db.exec("COMMIT");
    db.close();
    const store = openStore(file);
    expect(store.searchConversations("pomegranate")).toHaveLength(1);
    store.close();
  });
});
