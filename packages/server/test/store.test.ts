import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openStore, type Store } from "../src/store.ts";

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  stores.splice(0).forEach((s) => s.close());
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
function tempFile(): string {
  const d = mkdtempSync(path.join(tmpdir(), "co-store-"));
  dirs.push(d);
  return path.join(d, "test.db");
}
function open(file: string, clock?: () => Date): Store {
  const s = openStore(file, clock);
  stores.push(s);
  return s;
}

describe("store", () => {
  it("applies migrations once and survives reopening", () => {
    const file = tempFile();
    open(file).createConversation("one");
    stores.pop()?.close();
    const again = open(file);
    expect(again.listConversations(10).map((c) => c.title)).toEqual(["one"]);
  });

  it("orders messages by sequence and cascades deletes", () => {
    const s = open(":memory:");
    const c = s.createConversation("t");
    const u = s.insertMessage({ conversationId: c.id, role: "user", content: "hi", status: "complete", provider: null, model: null });
    const a = s.insertMessage({ conversationId: c.id, role: "assistant", content: "", status: "streaming", provider: "ollama", model: "m" });
    s.updateMessage(a.id, { content: "hello", status: "complete", usage: { completionTokens: 3 } });
    expect(s.listMessages(c.id).map((m) => [m.id, m.content, m.status])).toEqual([
      [u.id, "hi", "complete"],
      [a.id, "hello", "complete"],
    ]);
    expect(s.deleteConversation(c.id)).toBe(true);
    expect(s.listMessages(c.id)).toEqual([]);
    expect(s.deleteConversation(c.id)).toBe(false);
  });

  it("marks replies left streaming by a crash as interrupted", () => {
    const s = open(":memory:");
    const c = s.createConversation("t");
    s.insertMessage({ conversationId: c.id, role: "assistant", content: "par", status: "streaming", provider: "ollama", model: "m" });
    expect(s.recoverInterrupted()).toBe(1);
    expect(s.listMessages(c.id)[0]).toMatchObject({ status: "error", content: "par" });
  });

  it("tolerates corrupted usage JSON in a persisted row", () => {
    const file = tempFile();
    const s = open(file);
    const c = s.createConversation("t");
    const m = s.insertMessage({ conversationId: c.id, role: "assistant", content: "x", status: "complete", provider: null, model: null });
    const raw = new DatabaseSync(file);
    raw.prepare("UPDATE messages SET usage_json = ? WHERE id = ?").run("{not json", m.id);
    raw.close();
    expect(s.listMessages(c.id)[0]?.usage).toBeNull();
  });

  it("paginates conversations by updatedAt", () => {
    let t = Date.parse("2026-01-01T00:00:00Z");
    const s = open(":memory:", () => new Date((t += 1000)));
    for (let i = 0; i < 5; i++) s.createConversation(`c${i}`);
    const first = s.listConversations(2);
    expect(first.map((c) => c.title)).toEqual(["c4", "c3"]);
    expect(s.listConversations(2, first.at(-1)!.updatedAt).map((c) => c.title)).toEqual(["c2", "c1"]);
  });

  it("stores SQL-looking and unicode content verbatim", () => {
    const s = open(":memory:");
    const evil = "'); DROP TABLE messages;-- 👨‍👩‍👧‍👦 \u202Eabc";
    const c = s.createConversation(evil);
    s.insertMessage({ conversationId: c.id, role: "user", content: evil, status: "complete", provider: null, model: null });
    expect(s.listMessages(c.id)[0]?.content).toBe(evil);
    expect(s.getConversation(c.id)?.title).toBe(evil);
  });
});

describe("upgrade", () => {
  it("that fails leaves the file as it was", () => {
    const file = tempFile();
    const raw = new DatabaseSync(file);
    raw.exec("CREATE TABLE skills (x INTEGER)"); // a later version creates this table, so it fails there
    raw.close();
    expect(() => openStore(file)).toThrow(/Migration \d+ failed/);
    const after = new DatabaseSync(file);
    expect(after.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).toEqual([{ name: "skills" }]);
    after.close();
  });
});
