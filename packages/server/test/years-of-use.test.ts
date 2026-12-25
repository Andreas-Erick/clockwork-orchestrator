import { writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { TaskSummary, WorkspaceId } from "@co/core";
import { createLogger } from "../src/log.ts";
import { readOutcomes } from "../src/outcomes.ts";
import { createRagService } from "../src/rag.ts";
import { EngineScheduler } from "../src/scheduler.ts";
import { MIGRATIONS, openStore } from "../src/store.ts";
import { openTaskStore } from "../src/task-store.ts";
import { fsSearch } from "../src/tools.ts";
import { bootApp, createWorkspace, fakeOllama, getJson, ndjson, onCleanup, postJson, readSse, tempDir } from "./harness.ts";

/** What stays quick and complete after years of chats, tasks and files. */

function openBoth() {
  const store = openStore(":memory:");
  onCleanup(() => store.close());
  return { store, db: store.database, tasks: openTaskStore(store.database) };
}

/** How SQLite carries out every query `run` prepares. */
function plansOf(db: DatabaseSync, run: () => void): string {
  const prepare = vi.spyOn(db, "prepare");
  run();
  const asked = [...new Set(prepare.mock.calls.map(([sql]) => sql))];
  prepare.mockRestore();
  return asked.flatMap((sql) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((r) => r.detail)).join("\n");
}

describe("counts read while the app is open", () => {
  it("never go through every tool call or message", () => {
    const { db, tasks } = openBoth();
    const plans = plansOf(db, () => {
      tasks.countPendingApprovals();
      tasks.countSetAside();
      readOutcomes(db, new Date());
    });
    expect(plans).toContain("tool_calls");
    expect(plans).not.toMatch(/SCAN (tool_calls|c)\b/);
    expect(plansOf(db, () => db.prepare("UPDATE messages SET status = 'error' WHERE status = 'streaming'"))).not.toContain("SCAN messages\n");
  });

  it("aren't repeated for every word of a reply that loaded the model", async () => {
    let looks = 0;
    const base = fakeOllama({
      models: [{ name: "m", size: 4e9 }],
      chat: (_req, _raw, res) => {
        let n = 0;
        const next = () => {
          if (n++ === 60) return void res.end(ndjson([{ message: { content: "" }, done: true, eval_count: 60, load_duration: 1e9 }]));
          res.write(ndjson([{ message: { content: `w${n} ` } }]), () => setTimeout(next, 2));
        };
        next();
      },
    });
    const { app } = await bootApp({ ollama: (req, body, res) => (req.url === "/api/ps" && looks++, base(req, body, res)) });
    const status = await fetch(`${app.url}/api/engine/stream`);
    onCleanup(() => status.body!.cancel());
    expect(status.ok).toBe(true);
    const { conversation } = (await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } };
    looks = 0;
    const reply = await readSse<{ type: string }>(await postJson(app, `/api/conversations/${conversation.id}/messages`, { content: "hello", provider: "ollama", model: "m" }));
    expect(reply.filter((e) => e.type === "text").length).toBeGreaterThan(20);
    expect(looks).toBeLessThan(10);
  });
});

describe("removing a folder", () => {
  it("also removes its text from the search index", async () => {
    const { app } = await bootApp();
    const make = async (word: string) => {
      const dir = tempDir("co-years-");
      writeFileSync(path.join(dir, "a.md"), `The ${word} is here.\n`);
      const id = await createWorkspace(app, dir);
      expect((await postJson(app, `/api/workspaces/${id}/index`)).status).toBe(200);
      return id;
    };
    const gone = await make("pelican");
    await make("heron");
    expect((await fetch(`${app.url}/api/workspaces/${gone}`, { method: "DELETE" })).status).toBe(204);
    const left = app.store.database.prepare("SELECT content FROM rag_chunks_fts").all() as { content: string }[];
    expect(left.map((r) => r.content.trim())).toEqual([expect.stringContaining("heron")]);
  });

  it("clears what folders removed earlier left there, when the app is updated", () => {
    const file = path.join(tempDir("co-years-"), "old.db");
    const old = new DatabaseSync(file);
    old.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const m of MIGRATIONS.filter((x) => x.version < 25)) {
      old.exec(m.sql);
      old.prepare("INSERT INTO schema_migrations VALUES (?, '2026-01-01')").run(m.version);
    }
    const kept = openTaskStore(old).createWorkspace({ name: "w", path: "C:\\w", readOnly: false });
    const add = old.prepare("INSERT INTO rag_chunks_fts (chunk_id, workspace_id, header, content) VALUES (?, ?, 'h', ?)");
    add.run("1", kept.id, "kept");
    add.run("2", "a folder removed before", "left behind");
    old.close();
    const now = openStore(file);
    onCleanup(() => now.close());
    expect(now.database.prepare("SELECT content FROM rag_chunks_fts").all()).toEqual([{ content: "kept" }]);
  });

  it("finds each step's saved files without reading them all", () => {
    const { db } = openBoth();
    expect(plansOf(db, () => db.prepare("SELECT 1 FROM task_snapshots WHERE subtask_id = ?"))).toContain("SEARCH task_snapshots");
  });
});

describe("a big folder", () => {
  it("is searched past the first few hundred files", async () => {
    const dir = tempDir("co-years-");
    for (let i = 0; i < 420; i++) writeFileSync(path.join(dir, `f${String(i).padStart(3, "0")}.md`), i === 415 ? "quokka\n" : "text\n");
    const ctx = { rootReal: dir, readOnly: true, signal: new AbortController().signal };
    expect(await fsSearch.run(fsSearch.input.parse({ query: "quokka" }), ctx)).toContain("f415.md:1");
  });

  it("doesn't claim there is nothing when the search ran out of time", async () => {
    const dir = tempDir("co-years-");
    writeFileSync(path.join(dir, "a.md"), "text\n");
    writeFileSync(path.join(dir, "b.md"), "quokka\n");
    const ctx = { rootReal: dir, readOnly: true, signal: new AbortController().signal };
    // The clock jumps past the time limit after the first file.
    const real = Date.now();
    let asked = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (asked++ < 3 ? real : real + 60_000));
    const out = await fsSearch.run(fsSearch.input.parse({ query: "quokka" }), ctx).finally(() => clock.mockRestore());
    expect(out).toMatch(/^No matches in the first \d+ files?\. The folder has more/);
  });

  it("says when only part of it was prepared for search", async () => {
    const { app } = await bootApp();
    const dir = tempDir("co-years-");
    for (let i = 0; i < 400; i++) writeFileSync(path.join(dir, `f${i}.md`), "text\n");
    const id = await createWorkspace(app, dir);
    const index = async () => (await (await postJson(app, `/api/workspaces/${id}/index`)).json()) as { filesIndexed: number; moreFiles: boolean };
    expect(await index()).toMatchObject({ filesIndexed: 400, moreFiles: false });
    writeFileSync(path.join(dir, "one-more.md"), "text\n");
    expect(await index()).toMatchObject({ filesIndexed: 400, moreFiles: true });
  });
});

describe("folders searched by meaning", () => {
  it("keep only the last two in memory", async () => {
    const { app } = await bootApp({
      ollama: (req, body, res) => {
        if (req.url !== "/api/embed") return fakeOllama({ models: [{ name: "nomic-embed-text", size: 3e8 }] })(req, body, res);
        res.end(JSON.stringify({ embeddings: (JSON.parse(body) as { input: string[] }).input.map(() => [1, 0]) }));
      },
    });
    const folders: string[] = [];
    for (const name of ["a", "b", "c"]) {
      const dir = tempDir("co-years-");
      writeFileSync(path.join(dir, `${name}.md`), "pelican\n");
      const id = await createWorkspace(app, dir);
      expect(await (await postJson(app, `/api/workspaces/${id}/index`)).json()).toMatchObject({ embedded: true });
      folders.push(id);
    }
    const rag = createRagService({ db: app.store.database, engines: app.engines, scheduler: new EngineScheduler(1), log: createLogger({ level: "error", domain: "test", write: () => undefined }) });
    const prepare = vi.spyOn(app.store.database, "prepare");
    const loads = async (i: number) => {
      prepare.mockClear();
      await rag.retrieve(folders[i]!, "pelican", new AbortController().signal);
      return prepare.mock.calls.filter(([sql]) => sql.includes("SELECT id, embedding FROM rag_chunks")).length;
    };
    const seen = [];
    for (const i of [0, 1, 0, 2, 0, 1]) seen.push(await loads(i));
    prepare.mockRestore();
    expect(seen).toEqual([1, 1, 0, 1, 0, 1]);
  });
});

describe("the task list", () => {
  it("always has what waits for the user, and older tasks page by page", async () => {
    const { app } = await bootApp();
    const tasks = openTaskStore(app.store.database);
    const ws = tasks.createWorkspace({ name: "w", path: "C:\\w", readOnly: false });
    const at = app.store.database.prepare("UPDATE tasks SET state = ?, updated_at = ? WHERE id = ?");
    const goals = ["plan", "t1", "t2", "t3", "t4", "t5"];
    goals.forEach((goal, i) => {
      const t = tasks.createTask({ goal, workspaceId: ws.id as WorkspaceId, provider: "ollama", model: "m" });
      at.run(goal === "plan" ? "awaiting_plan_approval" : "done", `2026-12-0${i + 1}T00:00:00.000Z`, t.id);
    });
    type Page = { tasks: TaskSummary[]; nextBefore: string | null };
    const first = await getJson<Page>(app, "/api/tasks?limit=2");
    expect(first.tasks.map((t) => t.goal)).toEqual(["t5", "t4", "plan"]);
    const second = await getJson<Page>(app, `/api/tasks?limit=2&before=${first.nextBefore}`);
    expect(second.tasks.map((t) => t.goal)).toEqual(["t3", "t2"]);
    const last = await getJson<Page>(app, `/api/tasks?limit=5&before=${second.nextBefore}`);
    expect(last).toMatchObject({ tasks: [{ goal: "t1" }, { goal: "plan" }], nextBefore: null });
  });
});

describe("searching", () => {
  it("lets the index put the best chats first instead of sorting every match", () => {
    const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
    const { db } = openBoth();
    const search = prepare.mock.calls.map(([sql]) => sql).filter((sql) => sql.includes("messages_fts MATCH"));
    prepare.mockRestore();
    expect(search).toHaveLength(1);
    expect(plansOf(db, () => db.prepare(search[0]!))).not.toContain("TEMP B-TREE");
  });
});

describe("deleting a very long chat", () => {
  it("leaves none of its words in the search index, and keeps later deletions as thorough", () => {
    const { store, db } = openBoth();
    const add = (id: ReturnType<typeof store.createConversation>["id"], content: string) => store.insertMessage({ conversationId: id, role: "user", content, status: "complete", provider: null, model: null });
    const long = store.createConversation("long");
    for (let i = 0; i < 520; i++) add(long.id, `quokka number ${i}`);
    const other = store.createConversation("other");
    add(other.id, "a heron");
    expect(store.deleteConversation(long.id)).toBe(true);
    db.exec("CREATE VIRTUAL TABLE temp.words USING fts5vocab('main', 'messages_fts', 'row')");
    expect(db.prepare("SELECT term FROM temp.words ORDER BY term").all()).toEqual([{ term: "a" }, { term: "heron" }]);
    expect(JSON.stringify(db.prepare("SELECT block FROM messages_fts_data").all().map((r) => Buffer.from((r as { block: Uint8Array }).block).toString("latin1")))).not.toContain("uokka");
    expect(db.prepare("SELECT v FROM messages_fts_config WHERE k = 'secure-delete'").get()).toEqual({ v: 1 });
    expect(store.searchConversations("heron").map((h) => h.conversation.id)).toEqual([other.id]);
  });
});
