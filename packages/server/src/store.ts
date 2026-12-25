import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  ChatHit,
  Conversation,
  ConversationDocument,
  ConversationId,
  ConversationLedger,
  IntelligenceReceipt,
  MessageId,
  SEARCH_CHATS,
  StoredMessage,
  UsageStats,
  type MessageStatus,
  type ProviderId,
} from "@co/core";

/** Numbered, forward-only migrations, applied in a transaction at startup. */
export const MIGRATIONS: readonly { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX conversations_updated_at ON conversations(updated_at DESC);
      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        thinking TEXT,
        provider TEXT,
        model TEXT,
        status TEXT NOT NULL CHECK (status IN ('complete', 'streaming', 'error', 'aborted')),
        usage_json TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (conversation_id, seq)
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        read_only INTEGER NOT NULL CHECK (read_only IN (0, 1)),
        created_at TEXT NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY,
        goal TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        state TEXT NOT NULL,
        plan_json TEXT,
        summary TEXT,
        error TEXT,
        stage TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX tasks_updated_at ON tasks(updated_at DESC);
      CREATE INDEX tasks_workspace ON tasks(workspace_id);
      CREATE TABLE subtasks (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,
        goal TEXT NOT NULL,
        tools_json TEXT NOT NULL,
        check_json TEXT NOT NULL,
        state TEXT NOT NULL,
        iterations INTEGER NOT NULL DEFAULT 0,
        tokens_used INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        error TEXT,
        started_at TEXT,
        finished_at TEXT,
        UNIQUE (task_id, idx)
      );
      CREATE TABLE tool_calls (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subtask_id TEXT NOT NULL REFERENCES subtasks(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        args_json TEXT NOT NULL,
        mutating INTEGER NOT NULL CHECK (mutating IN (0, 1)),
        status TEXT NOT NULL,
        preview_json TEXT NOT NULL,
        output TEXT,
        deny_reason TEXT,
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX tool_calls_task ON tool_calls(task_id, created_at);
      CREATE INDEX tool_calls_subtask ON tool_calls(subtask_id);
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE conversations ADD COLUMN ledger_json TEXT;
      ALTER TABLE messages ADD COLUMN receipt_json TEXT;
      ALTER TABLE workspaces ADD COLUMN indexed_chunks INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE workspaces ADD COLUMN indexed_at TEXT;
      ALTER TABLE tool_calls ADD COLUMN edited_by_user INTEGER NOT NULL DEFAULT 0;

      CREATE TABLE task_snapshots (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        subtask_id TEXT NOT NULL REFERENCES subtasks(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        existed INTEGER NOT NULL CHECK (existed IN (0, 1)),
        before_content TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX task_snapshots_task ON task_snapshots(task_id, created_at DESC);

      CREATE TABLE workspace_instincts (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        rule TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('user', 'denial', 'gate_edit')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX workspace_instincts_ws ON workspace_instincts(workspace_id, created_at DESC);

      CREATE TABLE rag_chunks (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        rel_path TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        header TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding_json TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX rag_chunks_ws ON rag_chunks(workspace_id, rel_path);

      CREATE VIRTUAL TABLE rag_chunks_fts USING fts5(
        chunk_id UNINDEXED,
        workspace_id UNINDEXED,
        header,
        content,
        tokenize='unicode61'
      );

      CREATE TABLE mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        transport TEXT NOT NULL CHECK (transport IN ('stdio', 'http')),
        command TEXT,
        args_json TEXT NOT NULL,
        url TEXT,
        enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE intel_snapshots (
        cache_key TEXT PRIMARY KEY,
        task TEXT NOT NULL,
        custom_query TEXT,
        report_json TEXT NOT NULL,
        scanned_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 5,
    sql: `
      ALTER TABLE workspaces ADD COLUMN sensitive INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // Assay Marks: the pinned fingerprint of each MCP server; pending_json holds a changed mark awaiting review.
    version: 6,
    sql: `
      CREATE TABLE mcp_marks (
        server_id TEXT PRIMARY KEY REFERENCES mcp_servers(id) ON DELETE CASCADE,
        launch_hash TEXT NOT NULL,
        tools_hash TEXT NOT NULL,
        tools_json TEXT NOT NULL,
        pinned_at TEXT NOT NULL,
        checked_at TEXT NOT NULL,
        pending_json TEXT
      );
    `,
  },
  {
    // Movement Profile overrides, the golden-set Regression Bench and the Regulator's calibration samples.
    version: 7,
    sql: `
      CREATE TABLE profile_overrides (
        model TEXT PRIMARY KEY,
        override_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE golden_cases (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('chat', 'planner', 'report')),
        input_json TEXT NOT NULL,
        assertions_json TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('builtin', 'pinned_chat', 'pinned_task', 'user')),
        created_at TEXT NOT NULL
      );
      CREATE TABLE golden_runs (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        quantization TEXT,
        profile TEXT NOT NULL,
        engine_version TEXT,
        purpose TEXT NOT NULL CHECK (purpose IN ('bench', 'optimizer')),
        passed INTEGER NOT NULL,
        total INTEGER NOT NULL,
        results_json TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL
      );
      CREATE INDEX golden_runs_model ON golden_runs(provider, model, finished_at DESC);
      CREATE TABLE calibration_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
        passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
        source TEXT NOT NULL CHECK (source IN ('bench', 'task')),
        created_at TEXT NOT NULL
      );
      CREATE INDEX calibration_model ON calibration_samples(provider, model, id DESC);
    `,
  },
  {
    // Gear Train roles and per-step escalation, dependencies and confidence.
    version: 8,
    sql: `
      ALTER TABLE tasks ADD COLUMN roles_json TEXT;
      ALTER TABLE subtasks ADD COLUMN depends_on_json TEXT;
      ALTER TABLE subtasks ADD COLUMN model TEXT;
      ALTER TABLE subtasks ADD COLUMN escalated INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE subtasks ADD COLUMN escalation_reason TEXT;
      ALTER TABLE subtasks ADD COLUMN confidence REAL;
    `,
  },
  {
    // OCR readings of scanned PDF pages, keyed by the file's SHA-256: read once, shared by chat, search and tasks.
    version: 9,
    sql: `
      CREATE TABLE ocr_pages (
        sha256 TEXT NOT NULL,
        page INTEGER NOT NULL,
        model TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (sha256, page)
      );
    `,
  },
  {
    // Writing Bench (ADR-0011): checklist-judged writing cases, every answer kept, and the user's blind A/B choices.
    version: 10,
    sql: `
      CREATE TABLE writing_cases (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        task TEXT NOT NULL,
        body_json TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE writing_answers (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        case_id TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        answer TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        verdicts_json TEXT NOT NULL,
        score REAL,
        judge_model TEXT,
        self_judged INTEGER NOT NULL,
        error TEXT,
        judge_error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX writing_answers_latest ON writing_answers(case_id, provider, model, created_at DESC);
      CREATE TABLE writing_preferences (
        id TEXT PRIMARY KEY,
        case_id TEXT NOT NULL,
        a_answer_id TEXT NOT NULL,
        b_answer_id TEXT NOT NULL,
        choice TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // Web research (ADR-0014): a per-task opt-in, and API keys sealed with the OS keystore. Version 11 is unused.
    version: 12,
    sql: `
      ALTER TABLE tasks ADD COLUMN web_research INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE sealed_secrets (key TEXT PRIMARY KEY, store TEXT NOT NULL, sealed TEXT NOT NULL);
    `,
  },
  {
    // Scheduled tasks (ADR-0016).
    version: 13,
    sql: `
      CREATE TABLE schedules (
        id TEXT PRIMARY KEY,
        goal TEXT NOT NULL,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        roles_json TEXT,
        web_research INTEGER NOT NULL DEFAULT 0,
        time TEXT NOT NULL,
        days TEXT NOT NULL,
        start_without_asking INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_run_at TEXT,
        last_task_id TEXT,
        last_skip TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // The document a conversation is about (ADR-0021), and folder vectors as binary with the model that made them.
    version: 14,
    sql: `
      CREATE TABLE conversation_documents (
        conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        content TEXT NOT NULL,
        added_at TEXT NOT NULL
      );
      ALTER TABLE rag_chunks ADD COLUMN embedding BLOB;
      UPDATE rag_chunks SET embedding_json = NULL WHERE embedding_json IS NOT NULL;
      ALTER TABLE workspaces ADD COLUMN embedder TEXT;
    `,
  },
  {
    // The user's corrections of claim-check verdicts (ADR-0022), for calibrating each model's probabilities.
    version: 15,
    sql: `
      CREATE TABLE claim_verdicts (
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        claim TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        probability REAL NOT NULL CHECK (probability >= 0 AND probability <= 1),
        supported INTEGER NOT NULL CHECK (supported IN (0, 1)),
        created_at TEXT NOT NULL,
        PRIMARY KEY (message_id, claim)
      );
      CREATE INDEX claim_verdicts_model ON claim_verdicts(provider, model);
    `,
  },
  {
    // Drafts the user changed before approving them (ADR-0025). Unchanged approvals keep no text, only the count.
    version: 18,
    sql: `
      CREATE TABLE edit_lessons (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('email_reply', 'email_new', 'edit')),
        audience TEXT NOT NULL,
        topic TEXT NOT NULL,
        draft TEXT NOT NULL,
        approved TEXT NOT NULL,
        changed REAL NOT NULL CHECK (changed >= 0 AND changed <= 1),
        created_at TEXT NOT NULL
      );
      CREATE INDEX edit_lessons_kind ON edit_lessons(kind, created_at DESC);
    `,
  },
  {
    // The user's own decisions about email labels (ADR-0028): the sender and word counts, never the text.
    version: 19,
    sql: `
      CREATE TABLE triage_labels (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        thread_id TEXT NOT NULL,
        account TEXT NOT NULL,
        sender TEXT NOT NULL,
        words_json TEXT NOT NULL,
        proposed TEXT NOT NULL,
        chosen TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (account, message_id)
      );
      CREATE INDEX triage_labels_sender ON triage_labels(account, sender);
    `,
  },
  {
    // Writing Bench comparisons between two versions of the app (ADR-0024).
    version: 17,
    sql: "ALTER TABLE writing_answers ADD COLUMN version TEXT NOT NULL DEFAULT '';",
  },
  {
    // Tables read from page images on request, beside the page's own text (ADR-0010).
    version: 16,
    sql: `
      CREATE TABLE ocr_tables (
        sha256 TEXT NOT NULL,
        page INTEGER NOT NULL,
        model TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (sha256, page)
      );
    `,
  },
  {
    // Search in the text of old chats. rowid is the message's; a reply is indexed when it stops streaming.
    // secure-delete: a deleted chat's words leave the index at once, not at the next merge.
    version: 20,
    sql: `
      CREATE VIRTUAL TABLE messages_fts USING fts5(content, tokenize='unicode61 remove_diacritics 2');
      INSERT INTO messages_fts(messages_fts, rank) VALUES ('secure-delete', 1);
      INSERT INTO messages_fts(rowid, content) SELECT rowid, content FROM messages;
      CREATE TRIGGER messages_fts_insert AFTER INSERT ON messages WHEN new.status <> 'streaming' BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER messages_fts_update AFTER UPDATE OF content, status ON messages WHEN new.status <> 'streaming' BEGIN
        DELETE FROM messages_fts WHERE rowid = new.rowid;
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER messages_fts_delete AFTER DELETE ON messages BEGIN
        DELETE FROM messages_fts WHERE rowid = old.rowid;
      END;
    `,
  },
  {
    // One review after a scheduled run (ADR-0030): what the run saw, when its result was opened, and each occurrence.
    version: 21,
    sql: `
      ALTER TABLE tasks ADD COLUMN review_later INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN opened_at TEXT;
      CREATE INDEX tool_calls_waiting ON tool_calls(created_at) WHERE status = 'set_aside';
      CREATE TABLE run_emails (
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        account TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender TEXT NOT NULL,
        subject TEXT NOT NULL,
        date TEXT NOT NULL,
        PRIMARY KEY (task_id, account, message_id)
      );
      CREATE TABLE schedule_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        schedule_id TEXT NOT NULL,
        occurrence TEXT NOT NULL,
        handled_at TEXT NOT NULL,
        task_id TEXT,
        skip TEXT,
        by_hand INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX schedule_runs_schedule ON schedule_runs(schedule_id, id DESC);
    `,
  },
  {
    // Skills the user imported or wrote (ADR-0032), text only.
    version: 22,
    sql: `
      CREATE TABLE skills (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        description TEXT NOT NULL,
        body TEXT NOT NULL,
        files_json TEXT NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('written', 'imported')),
        license TEXT,
        version TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    // Quizzes from documents (ADR-0033). Days are the user's local calendar days; a null due_on is finished.
    version: 23,
    sql: `
      CREATE TABLE quiz_decks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        until TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE quiz_items (
        id TEXT PRIMARY KEY,
        deck_id TEXT NOT NULL REFERENCES quiz_decks(id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        quote TEXT NOT NULL,
        page INTEGER,
        wrong_json TEXT NOT NULL,
        stage INTEGER NOT NULL CHECK (stage >= 0),
        due_on TEXT,
        last_on TEXT
      );
      CREATE INDEX quiz_items_deck ON quiz_items(deck_id);
      CREATE INDEX quiz_items_due ON quiz_items(due_on);
      CREATE TABLE quiz_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id TEXT NOT NULL REFERENCES quiz_items(id) ON DELETE CASCADE,
        mark TEXT NOT NULL CHECK (mark IN ('knew', 'partly', 'missed')),
        reviewed_on TEXT NOT NULL,
        gap_days INTEGER
      );
      CREATE INDEX quiz_reviews_item ON quiz_reviews(item_id);
      CREATE INDEX quiz_reviews_day ON quiz_reviews(reviewed_on);
    `,
  },
  {
    // Folders whose commands run in a container (ADR-0034).
    version: 24,
    sql: "ALTER TABLE workspaces ADD COLUMN container TEXT CHECK (container IN ('node', 'python'));",
  },
  {
    // Counted every two seconds, on start and per step: without these, years of use mean reading whole tables.
    // The last line clears passages of folders removed before removal did that itself.
    version: 25,
    sql: `
      CREATE INDEX tool_calls_status ON tool_calls(status, name, decided_at);
      CREATE INDEX messages_streaming ON messages(status) WHERE status = 'streaming';
      CREATE INDEX task_snapshots_subtask ON task_snapshots(subtask_id);
      DELETE FROM rag_chunks_fts WHERE workspace_id NOT IN (SELECT id FROM workspaces);
    `,
  },
];

export interface MessagePatch {
  readonly content?: string;
  readonly thinking?: string | null;
  readonly status?: MessageStatus;
  readonly usage?: UsageStats | null;
  readonly error?: string | null;
  readonly receipt?: IntelligenceReceipt | null;
}

export interface Store {
  createConversation(title: string): Conversation;
  listConversations(limit: number, beforeUpdatedAt?: string): Conversation[];
  /** Chats whose title, document name or messages hold every word (the beginning of a word is enough). */
  searchConversations(query: string): ChatHit[];
  getConversation(id: ConversationId): Conversation | undefined;
  renameConversation(id: ConversationId, title: string): Conversation | undefined;
  updateConversationLedger(id: ConversationId, ledger: ConversationLedger | null): Conversation | undefined;
  deleteConversation(id: ConversationId): boolean;
  hasMessages(conversationId: ConversationId): boolean;
  listMessages(conversationId: ConversationId): StoredMessage[];
  insertMessage(input: {
    conversationId: ConversationId;
    role: "user" | "assistant";
    content: string;
    status: MessageStatus;
    provider: ProviderId | null;
    model: string | null;
  }): StoredMessage;
  updateMessage(id: MessageId, patch: MessagePatch): StoredMessage;
  getMessage(id: MessageId): StoredMessage | undefined;
  /** The document attached to a conversation: kept until it is replaced, removed or the conversation is deleted. */
  setDocument(id: ConversationId, doc: { name: string; content: string }): void;
  getDocument(id: ConversationId): { name: string; content: string } | null;
  documentInfo(id: ConversationId): ConversationDocument | null;
  removeDocument(id: ConversationId): boolean;
  /** Marks messages left streaming by a crash or restart as errors. Returns how many. */
  recoverInterrupted(): number;
  /** The underlying database, for sibling repositories that share the connection. */
  readonly database: DatabaseSync;
  close(): void;
}

/** Messages looked at to find the chats a search returns. */
const SEARCH_MESSAGES = 400;
/** Marks around the found words in a snippet; control characters don't occur in chat text. */
const HIT_START = "\u0002";
const HIT_END = "\u0003";

const HitRow = z.object({ conversation_id: z.string(), id: z.string(), role: z.string(), created_at: z.string(), snippet: z.string() });

function snippetParts(raw: string): { text: string; hit: boolean }[] {
  return raw
    .replace(/\s+/g, " ")
    .split(HIT_START)
    .flatMap((piece, i) => {
      if (i === 0) return [{ text: piece, hit: false }];
      const [hit = "", after = ""] = piece.split(HIT_END);
      return [{ text: hit, hit: true }, { text: after, hit: false }];
    })
    .filter((p) => p.text !== "");
}

/** Shape of a messages row as node:sqlite returns it; parsed, not cast, at the storage boundary. */
const MessageRow = z.object({
  id: z.string(),
  conversation_id: z.string(),
  role: z.string(),
  content: z.string(),
  thinking: z.string().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  status: z.string(),
  usage_json: z.string().nullable(),
  receipt_json: z.string().nullable(),
  error: z.string().nullable(),
  created_at: z.string(),
});

/** Case and accents don't matter in a search, as in the index (unicode61 remove_diacritics). */
const fold = (s: string): string => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

const DocumentRow = z.object({ name: z.string(), content: z.string() });

function parseOptionalJson<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }, json: unknown): T | null {
  if (typeof json !== "string") return null;
  try {
    const parsed = schema.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function rowToMessage(raw: unknown): StoredMessage {
  const row = MessageRow.parse(raw);
  const receipt = parseOptionalJson(IntelligenceReceipt, row.receipt_json);
  // Persisted rows are external input too: validate on read.
  return StoredMessage.parse({
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    thinking: row.thinking,
    provider: row.provider,
    model: row.model,
    status: row.status,
    usage: parseOptionalJson(UsageStats, row.usage_json),
    error: row.error,
    createdAt: row.created_at,
    ...(receipt ? { receipt } : {}),
  });
}

function rowToConversation(row: Record<string, unknown>): Conversation {
  const ledger = parseOptionalJson(ConversationLedger, row["ledger_json"]);
  return Conversation.parse({
    id: row["id"],
    title: row["title"],
    createdAt: row["created_at"],
    updatedAt: row["updated_at"],
    ...(ledger ? { ledger } : {}),
  });
}

/** From this many messages on, deleting a chat rewrites the search index instead of wiping word by word. */
const LONG_CHAT = 500;

export function openStore(file: string, now: () => Date = () => new Date()): Store {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  // One transaction for all of them: an upgrade happens whole or not at all, and the disk is flushed once instead of
  // once per version, which on a slow disk is most of the first start.
  db.exec("BEGIN");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
    const applied = new Set((db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map((r) => r.version));
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      try {
        db.exec(m.sql);
        db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(m.version, now().toISOString());
      } catch (err) {
        throw new Error(`Migration ${m.version} failed`, { cause: err });
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    db.close();
    throw err;
  }

  const stmt = {
    insertConv: db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)"),
    listConv: db.prepare("SELECT * FROM conversations ORDER BY updated_at DESC, id DESC LIMIT ?"),
    listConvBefore: db.prepare("SELECT * FROM conversations WHERE updated_at < ? ORDER BY updated_at DESC, id DESC LIMIT ?"),
    searchMsg: db.prepare(
      `SELECT m.conversation_id, m.id, m.role, m.created_at, snippet(messages_fts, 0, '${HIT_START}', '${HIT_END}', '…', 18) AS snippet
       FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid WHERE messages_fts MATCH ? ORDER BY rank LIMIT ${SEARCH_MESSAGES}`,
    ),
    allTitles: db.prepare("SELECT c.id, c.title, d.name AS document FROM conversations c LEFT JOIN conversation_documents d ON d.conversation_id = c.id ORDER BY c.updated_at DESC"),
    getConv: db.prepare("SELECT * FROM conversations WHERE id = ?"),
    renameConv: db.prepare("UPDATE conversations SET title = ?, updated_at = ? WHERE id = ?"),
    ledgerConv: db.prepare("UPDATE conversations SET ledger_json = ?, updated_at = ? WHERE id = ?"),
    touchConv: db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?"),
    deleteConv: db.prepare("DELETE FROM conversations WHERE id = ?"),
    hasMsg: db.prepare("SELECT 1 FROM messages WHERE conversation_id = ? LIMIT 1"),
    countMsg: db.prepare("SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?"),
    listMsg: db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq ASC"),
    nextSeq: db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM messages WHERE conversation_id = ?"),
    insertMsg: db.prepare(
      "INSERT INTO messages (id, conversation_id, seq, role, content, thinking, provider, model, status, usage_json, receipt_json, error, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, NULL, NULL, NULL, ?)",
    ),
    getMsg: db.prepare("SELECT * FROM messages WHERE id = ?"),
    setDoc: db.prepare(
      "INSERT INTO conversation_documents (conversation_id, name, sha256, content, added_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (conversation_id) DO UPDATE SET name = excluded.name, sha256 = excluded.sha256, content = excluded.content, added_at = excluded.added_at",
    ),
    getDoc: db.prepare("SELECT name, content FROM conversation_documents WHERE conversation_id = ?"),
    docInfo: db.prepare("SELECT name, length(content) AS chars, added_at AS addedAt FROM conversation_documents WHERE conversation_id = ?"),
    removeDoc: db.prepare("DELETE FROM conversation_documents WHERE conversation_id = ?"),
    recover: db.prepare("UPDATE messages SET status = 'error', error = 'Interrupted: the server stopped while this reply was streaming.' WHERE status = 'streaming'"),
  };

  function transaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  return {
    createConversation(title) {
      const ts = now().toISOString();
      const id = randomUUID();
      stmt.insertConv.run(id, title, ts, ts);
      return Conversation.parse({ id, title, createdAt: ts, updatedAt: ts });
    },
    listConversations(limit, before) {
      const rows = before ? stmt.listConvBefore.all(before, limit) : stmt.listConv.all(limit);
      return rows.map((r) => rowToConversation(r as Record<string, unknown>));
    },
    searchConversations(query) {
      const words = fold(query).match(/[\p{L}\p{N}]+/gu) ?? [];
      // The index folds the terms its own way, which isn't ours for Korean, kana, Hindi, й and others: it gets them as typed.
      const terms = query.normalize("NFC").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
      if (words.length === 0) return [];
      const has = (text: string) => ((folded) => words.every((w) => folded.includes(w)))(fold(text));
      const found = new Map<string, Omit<ChatHit, "conversation">>();
      // The best message of each chat, best first.
      for (const raw of stmt.searchMsg.all(terms.map((w) => `"${w}"*`).join(" "))) {
        const r = HitRow.parse(raw);
        if (!found.has(r.conversation_id)) {
          found.set(r.conversation_id, { document: null, message: { id: r.id as MessageId, role: r.role === "user" ? "user" : "assistant", createdAt: r.created_at, snippet: snippetParts(r.snippet) } });
        }
      }
      // A title or document name says what a chat is about, so those come first.
      const named = (stmt.allTitles.all() as { id: string; title: string; document: string | null }[]).filter((c) => has(c.title) || (c.document !== null && has(c.document)));
      const order = [...new Set([...named.map((c) => c.id), ...found.keys()])].slice(0, SEARCH_CHATS);
      const documents = new Map(named.map((c) => [c.id, c.document !== null && has(c.document) ? c.document : null]));
      return order.flatMap((id) => {
        const row = stmt.getConv.get(id);
        return row ? [ChatHit.parse({ conversation: rowToConversation(row as Record<string, unknown>), message: found.get(id)?.message ?? null, document: documents.get(id) ?? null })] : [];
      });
    },
    getConversation(id) {
      const row = stmt.getConv.get(id);
      return row ? rowToConversation(row as Record<string, unknown>) : undefined;
    },
    renameConversation(id, title) {
      stmt.renameConv.run(title, now().toISOString(), id);
      const row = stmt.getConv.get(id);
      return row ? rowToConversation(row as Record<string, unknown>) : undefined;
    },
    updateConversationLedger(id, ledger) {
      stmt.ledgerConv.run(ledger === null ? null : JSON.stringify(ledger), now().toISOString(), id);
      const row = stmt.getConv.get(id);
      return row ? rowToConversation(row as Record<string, unknown>) : undefined;
    },
    deleteConversation(id) {
      const remove = () => Number(stmt.deleteConv.run(id).changes) > 0;
      if ((stmt.countMsg.get(id) as { n: number }).n < LONG_CHAT) return remove();
      // Wiping thousands of messages from the index one by one takes seconds; rewriting it once leaves nothing behind either.
      return transaction(() => {
        db.exec("INSERT INTO messages_fts(messages_fts, rank) VALUES ('secure-delete', 0)");
        const removed = remove();
        db.exec("INSERT INTO messages_fts(messages_fts) VALUES ('optimize')");
        db.exec("INSERT INTO messages_fts(messages_fts, rank) VALUES ('secure-delete', 1)");
        return removed;
      });
    },
    hasMessages: (conversationId) => stmt.hasMsg.get(conversationId) !== undefined,
    listMessages(conversationId) {
      return stmt.listMsg.all(conversationId).map((r) => rowToMessage(r));
    },
    insertMessage(input) {
      return transaction(() => {
        const ts = now().toISOString();
        const id = randomUUID();
        const { seq } = stmt.nextSeq.get(input.conversationId) as { seq: number };
        stmt.insertMsg.run(id, input.conversationId, seq, input.role, input.content, input.provider, input.model, input.status, ts);
        stmt.touchConv.run(ts, input.conversationId);
        return rowToMessage(stmt.getMsg.get(id));
      });
    },
    updateMessage(id, patch) {
      const sets: string[] = [];
      const values: (string | null)[] = [];
      if (patch.content !== undefined) (sets.push("content = ?"), values.push(patch.content));
      if (patch.thinking !== undefined) (sets.push("thinking = ?"), values.push(patch.thinking));
      if (patch.status !== undefined) (sets.push("status = ?"), values.push(patch.status));
      if (patch.usage !== undefined) (sets.push("usage_json = ?"), values.push(patch.usage === null ? null : JSON.stringify(patch.usage)));
      if (patch.receipt !== undefined) (sets.push("receipt_json = ?"), values.push(patch.receipt === null ? null : JSON.stringify(patch.receipt)));
      if (patch.error !== undefined) (sets.push("error = ?"), values.push(patch.error));
      if (sets.length > 0) db.prepare(`UPDATE messages SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
      const row = stmt.getMsg.get(id);
      if (!row) throw new Error(`Message ${id} not found`);
      return rowToMessage(row);
    },
    setDocument(id, doc) {
      stmt.setDoc.run(id, doc.name, createHash("sha256").update(doc.content).digest("hex"), doc.content, now().toISOString());
    },
    getDocument(id) {
      const row = DocumentRow.safeParse(stmt.getDoc.get(id));
      return row.success ? row.data : null;
    },
    documentInfo(id) {
      const row = ConversationDocument.safeParse({ ...stmt.docInfo.get(id) });
      return row.success ? row.data : null;
    },
    removeDocument(id) {
      return Number(stmt.removeDoc.run(id).changes) > 0;
    },
    getMessage(id) {
      const row = stmt.getMsg.get(id);
      return row ? rowToMessage(row) : undefined;
    },
    recoverInterrupted() {
      return Number(stmt.recover.run().changes);
    },
    database: db,
    close() {
      db.close();
    },
  };
}

export { ConversationId, MessageId };
