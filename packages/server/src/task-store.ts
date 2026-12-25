import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  AcceptanceCheck,
  McpMarkDiff,
  McpServerConfig,
  McpServerMark,
  ModelRoles,
  Plan,
  REVIEW_LATER_TOOLS,
  RunEmail,
  Subtask,
  Task,
  ToolCallRecord,
  ToolPreview,
  Workspace,
  WorkspaceInstinct,
  type PlannedSubtask,
  type SubtaskId,
  type TaskId,
  type TaskSummary,
  type TaskView,
  type ToolCallId,
  type ContainerEnvironment,
  type WorkspaceId,
} from "@co/core";
import { McpToolDigest, diffMcpMark, type McpMarkRecorder } from "./mcp-mark.ts";

type Row = Record<string, unknown>;

/**
 * Turns a planned step's 1-based "dependsOn" into 0-based indexes of EARLIER steps. A step without the field
 * waits for every earlier step, which is the safe default; references to itself or later steps are dropped.
 */
export function resolveDependsOn(dependsOn: readonly number[] | undefined, index: number): number[] {
  if (dependsOn === undefined) return Array.from({ length: index }, (_, i) => i);
  return [...new Set(dependsOn.map((n) => n - 1).filter((i) => i >= 0 && i < index))].sort((a, b) => a - b);
}

function parseJson<S extends z.ZodType>(schema: S, raw: unknown, fallback: z.output<S>): z.output<S> {
  if (typeof raw !== "string") return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

const rowToWorkspace = (r: Row): Workspace =>
  Workspace.parse({
    id: r["id"],
    name: r["name"],
    path: r["path"],
    readOnly: r["read_only"] === 1,
    sensitive: r["sensitive"] === 1,
    container: r["container"] ?? null,
    createdAt: r["created_at"],
    ...(typeof r["indexed_chunks"] === "number" ? { indexedChunks: r["indexed_chunks"] } : {}),
    ...(r["indexed_at"] !== undefined ? { indexedAt: (r["indexed_at"] as string | null) ?? null } : {}),
  });

const rowToInstinct = (r: Row): WorkspaceInstinct =>
  WorkspaceInstinct.parse({
    id: r["id"],
    workspaceId: r["workspace_id"],
    rule: r["rule"],
    source: r["source"],
    createdAt: r["created_at"],
  });

/** A changed mark awaiting review, as stored: the observed tool digests ride along so accepting can pin them. */
const PendingMark = z.strictObject({
  launchHash: z.string(),
  toolsHash: z.string().nullable(),
  tools: z.array(McpToolDigest).nullable(),
  diff: McpMarkDiff,
  seenAt: z.string(),
});

const MCP_SERVER_SELECT = `SELECT s.*, m.launch_hash AS mark_launch_hash, m.tools_hash AS mark_tools_hash, m.pinned_at AS mark_pinned_at,
  m.checked_at AS mark_checked_at, m.pending_json AS mark_pending_json
  FROM mcp_servers s LEFT JOIN mcp_marks m ON m.server_id = s.id`;

function rowToMcpMark(r: Row): McpServerMark | null {
  if (typeof r["mark_launch_hash"] !== "string") return null;
  const pending = parseJson(PendingMark.nullable(), r["mark_pending_json"], null);
  return McpServerMark.parse({
    state: pending ? "changed" : "pinned",
    launchHash: r["mark_launch_hash"],
    toolsHash: r["mark_tools_hash"],
    pinnedAt: r["mark_pinned_at"],
    checkedAt: r["mark_checked_at"],
    pending: pending ? { launchHash: pending.launchHash, toolsHash: pending.toolsHash, diff: pending.diff, seenAt: pending.seenAt } : null,
  });
}

const rowToMcpServer = (r: Row): McpServerConfig =>
  McpServerConfig.parse({
    id: r["id"],
    name: r["name"],
    transport: r["transport"],
    command: (r["command"] as string | null) ?? null,
    args: parseJson(z.array(z.string()), r["args_json"], []),
    url: (r["url"] as string | null) ?? null,
    enabled: r["enabled"] === 1,
    createdAt: r["created_at"],
    mark: rowToMcpMark(r),
  });

const rowToTask = (r: Row): Task =>
  Task.parse({
    id: r["id"],
    goal: r["goal"],
    workspaceId: r["workspace_id"],
    provider: r["provider"],
    model: r["model"],
    roles: parseJson(ModelRoles.nullable(), r["roles_json"], null),
    webResearch: r["web_research"] === 1,
    ...(r["review_later"] === 1 ? { reviewLater: true } : {}),
    state: r["state"],
    plan: parseJson(Plan.nullable(), r["plan_json"], null),
    summary: r["summary"] ?? null,
    error: r["error"] ?? null,
    stage: r["stage"] ?? null,
    createdAt: r["created_at"],
    updatedAt: r["updated_at"],
  });

const rowToSubtask = (r: Row): Subtask =>
  Subtask.parse({
    id: r["id"],
    taskId: r["task_id"],
    index: r["idx"],
    goal: r["goal"],
    tools: parseJson(z.array(z.string()), r["tools_json"], []),
    check: parseJson(AcceptanceCheck, r["check_json"], { kind: "none" }),
    dependsOn: parseJson(z.array(z.number().int().nonnegative()), r["depends_on_json"], []),
    state: r["state"],
    model: (r["model"] as string | null | undefined) ?? null,
    escalated: r["escalated"] === 1,
    escalationReason: (r["escalation_reason"] as string | null | undefined) ?? null,
    confidence: typeof r["confidence"] === "number" ? r["confidence"] : null,
    iterations: r["iterations"],
    tokensUsed: r["tokens_used"],
    attempts: r["attempts"],
    summary: r["summary"] ?? null,
    error: r["error"] ?? null,
    startedAt: r["started_at"] ?? null,
    finishedAt: r["finished_at"] ?? null,
  });

const rowToToolCall = (r: Row): ToolCallRecord =>
  ToolCallRecord.parse({
    id: r["id"],
    taskId: r["task_id"],
    subtaskId: r["subtask_id"],
    name: r["name"],
    args: parseJson(z.record(z.string(), z.unknown()), r["args_json"], {}),
    mutating: r["mutating"] === 1,
    status: r["status"],
    preview: parseJson(ToolPreview, r["preview_json"], { kind: "none" }),
    output: r["output"] ?? null,
    denyReason: r["deny_reason"] ?? null,
    createdAt: r["created_at"],
    decidedAt: r["decided_at"] ?? null,
    ...(r["edited_by_user"] === 1 ? { editedByUser: true } : {}),
  });

type TaskPatch = Partial<Pick<Task, "state" | "plan" | "summary" | "error" | "stage">>;
type SubtaskPatch = Partial<
  Pick<Subtask, "state" | "iterations" | "tokensUsed" | "attempts" | "summary" | "error" | "startedAt" | "finishedAt" | "model" | "escalated" | "escalationReason" | "confidence">
>;
type ToolCallPatch = Partial<Pick<ToolCallRecord, "status" | "args" | "preview" | "output" | "denyReason" | "decidedAt" | "editedByUser">>;

const TASK_COLS: Record<keyof TaskPatch, string> = { state: "state", plan: "plan_json", summary: "summary", error: "error", stage: "stage" };
const SUBTASK_COLS: Record<keyof SubtaskPatch, string> = {
  state: "state",
  iterations: "iterations",
  tokensUsed: "tokens_used",
  attempts: "attempts",
  summary: "summary",
  error: "error",
  startedAt: "started_at",
  finishedAt: "finished_at",
  model: "model",
  escalated: "escalated",
  escalationReason: "escalation_reason",
  confidence: "confidence",
};
const TOOLCALL_COLS: Record<keyof ToolCallPatch, string> = {
  status: "status",
  args: "args_json",
  preview: "preview_json",
  output: "output",
  denyReason: "deny_reason",
  decidedAt: "decided_at",
  editedByUser: "edited_by_user",
};

function buildUpdate(table: string, cols: Record<string, string>, patch: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const sets: string[] = [];
  const values: (string | number | null)[] = [];
  for (const [k, v] of Object.entries({ ...patch })) {
    const col = cols[k];
    if (!col || v === undefined) continue;
    sets.push(`${col} = ?`);
    if (v === null) values.push(null);
    else if (typeof v === "boolean") values.push(v ? 1 : 0);
    else if (typeof v === "object") values.push(JSON.stringify(v));
    else values.push(v as string | number);
  }
  for (const [col, v] of Object.entries(extra)) (sets.push(`${col} = ?`), values.push(v as string));
  return { sql: `UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`, values, empty: sets.length === 0 };
}

function snapshotBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (typeof value === "string") return Buffer.from(value, "utf8");
  return null;
}

export interface FileSnapshot {
  readonly relPath: string;
  readonly existed: boolean;
  /** Exact pre-run bytes (BLOB), so non-UTF-8 files restore byte-for-byte. */
  readonly beforeContent: Uint8Array | null;
}

export interface TaskStore extends McpMarkRecorder {
  listWorkspaces(): Workspace[];
  getWorkspace(id: WorkspaceId): Workspace | undefined;
  createWorkspace(input: { name: string; path: string; readOnly: boolean; sensitive?: boolean }): Workspace;
  setWorkspaceContainer(id: WorkspaceId, container: ContainerEnvironment | null): Workspace | undefined;
  deleteWorkspace(id: WorkspaceId): boolean;
  listInstincts(workspaceId: WorkspaceId): WorkspaceInstinct[];
  addInstinct(input: { workspaceId: WorkspaceId; rule: string; source: WorkspaceInstinct["source"] }): WorkspaceInstinct;
  deleteInstinct(id: string): boolean;
  /** Prompt Codebook Optimization ([MI] p.10): dynamically routes top S = 4 relevant instincts per task. */
  selectRelevantInstincts(workspaceId: WorkspaceId, query: string, maxSelect?: number): WorkspaceInstinct[];
  listMcpServers(): McpServerConfig[];
  addMcpServer(input: { name: string; transport: "stdio" | "http"; command?: string | undefined; args?: readonly string[] | undefined; url?: string | undefined }): McpServerConfig;
  deleteMcpServer(id: string): boolean;
  /**
   * Pins the reviewed pending mark. "stale" when the pending mark is no longer the one the user saw (or there is none);
   * undefined when the server doesn't exist.
   */
  acceptMcpMark(serverId: string, reviewed: { launchHash: string; toolsHash: string | null }): McpServerConfig | "stale" | undefined;
  createTask(input: { goal: string; workspaceId: WorkspaceId; provider: Task["provider"]; model: string; roles?: ModelRoles | undefined; webResearch?: boolean; reviewLater?: boolean }): Task;
  getTask(id: TaskId): Task | undefined;
  /** The newest tasks, or the newest ones changed before a time. */
  listTasks(limit: number, before?: string): TaskSummary[];
  /** Every task that isn't over, however old: a plan can wait for its answer for weeks. */
  listOpenTasks(): TaskSummary[];
  /** Whether a plan for this folder waits for the user's approval. */
  hasWaitingPlan(id: WorkspaceId): boolean;
  updateTask(id: TaskId, patch: TaskPatch): Task;
  replaceSubtasks(taskId: TaskId, planned: readonly PlannedSubtask[]): Subtask[];
  listSubtasks(taskId: TaskId): Subtask[];
  updateSubtask(id: SubtaskId, patch: SubtaskPatch): Subtask;
  insertToolCall(input: Omit<ToolCallRecord, "id" | "createdAt" | "decidedAt" | "output" | "denyReason" | "editedByUser">): ToolCallRecord;
  updateToolCall(id: ToolCallId, patch: ToolCallPatch): ToolCallRecord;
  getToolCall(id: ToolCallId): ToolCallRecord | undefined;
  recordSnapshot(input: { taskId: TaskId; subtaskId: SubtaskId; relPath: string; existed: boolean; beforeContent: Uint8Array | null }): void;
  listSnapshots(taskId: TaskId): FileSnapshot[];
  clearSnapshots(taskId: TaskId): void;
  /** Label changes and drafts set aside for review, of one task or of all, oldest first. */
  listSetAside(taskId?: TaskId): ToolCallRecord[];
  /** Every tool call of a task, oldest first (a view shows only the newest). */
  listToolCalls(taskId: TaskId): ToolCallRecord[];
  countSetAside(): number;
  recordRunEmails(taskId: TaskId, account: string, emails: readonly Omit<RunEmail, "account">[]): void;
  listRunEmails(taskId: TaskId): RunEmail[];
  /** Notes the first time the user looked at a finished run. */
  markOpened(taskId: TaskId): void;
  /** Goals of the runs that stopping the server would cut off, newest first. */
  activeGoals(): string[];
  /** Everything standing still until the user answers: tool calls to allow and plans to approve. */
  countPendingApprovals(): number;
  view(taskId: TaskId): TaskView | undefined;
  recoverInterrupted(): number;
}

const REVIEWABLE = [...REVIEW_LATER_TOOLS].map((n) => `'${n}'`).join(", ");
/**
 * What the review lists: proposals waiting for an answer, and one being saved right now. Until Gmail has it, it can
 * still come back, and a list that dropped it in between would drop the user's edits with it.
 */
const IN_REVIEW = `(status = 'set_aside' OR (status = 'running' AND decided_at IS NULL AND name IN (${REVIEWABLE})))`;

const SUMMARIES = "SELECT id, goal, state, updated_at, (SELECT COUNT(*) FROM tool_calls c WHERE c.task_id = tasks.id AND c.status = 'set_aside') AS to_review FROM tasks";
const rowToSummary = (r: Row): TaskSummary => ({
  id: r["id"] as TaskId,
  goal: String(r["goal"]),
  state: r["state"] as Task["state"],
  updatedAt: String(r["updated_at"]),
  ...(Number(r["to_review"]) > 0 ? { toReview: Number(r["to_review"]) } : {}),
});

export function openTaskStore(db: DatabaseSync, now: () => Date = () => new Date()): TaskStore {
  const ts = () => now().toISOString();
  const one = (sql: string, ...params: (string | number | null)[]) => db.prepare(sql).get(...params) as Row | undefined;
  const all = (sql: string, ...params: (string | number | null)[]) => db.prepare(sql).all(...params) as Row[];

  const store: TaskStore = {
    listWorkspaces: () => all("SELECT * FROM workspaces ORDER BY name COLLATE NOCASE").map(rowToWorkspace),
    getWorkspace: (id) => {
      const r = one("SELECT * FROM workspaces WHERE id = ?", id);
      return r ? rowToWorkspace(r) : undefined;
    },
    createWorkspace(input) {
      const id = randomUUID();
      db.prepare("INSERT INTO workspaces (id, name, path, read_only, sensitive, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
        id,
        input.name,
        input.path,
        input.readOnly ? 1 : 0,
        input.sensitive ? 1 : 0,
        ts(),
      );
      return rowToWorkspace(one("SELECT * FROM workspaces WHERE id = ?", id)!);
    },
    setWorkspaceContainer(id, container) {
      db.prepare("UPDATE workspaces SET container = ? WHERE id = ?").run(container, id);
      return store.getWorkspace(id);
    },
    deleteWorkspace(id) {
      db.exec("BEGIN IMMEDIATE");
      try {
        // The full-text table has no foreign key, so removing the folder doesn't reach it.
        db.prepare("DELETE FROM rag_chunks_fts WHERE workspace_id = ?").run(id);
        const removed = Number(db.prepare("DELETE FROM workspaces WHERE id = ?").run(id).changes) > 0;
        db.exec("COMMIT");
        return removed;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },

    listInstincts: (workspaceId) =>
      all("SELECT * FROM workspace_instincts WHERE workspace_id = ? ORDER BY created_at DESC", workspaceId).map(rowToInstinct),

    addInstinct(input) {
      const normalized = input.rule.trim();
      const existing = all("SELECT * FROM workspace_instincts WHERE workspace_id = ?", input.workspaceId)
        .map(rowToInstinct)
        .find((i) => i.rule.toLowerCase() === normalized.toLowerCase());
      if (existing) return existing;
      const id = randomUUID();
      db.prepare("INSERT INTO workspace_instincts (id, workspace_id, rule, source, created_at) VALUES (?, ?, ?, ?, ?)").run(
        id,
        input.workspaceId,
        normalized,
        input.source,
        ts(),
      );
      return rowToInstinct(one("SELECT * FROM workspace_instincts WHERE id = ?", id)!);
    },

    deleteInstinct: (id) => Number(db.prepare("DELETE FROM workspace_instincts WHERE id = ?").run(id).changes) > 0,

    selectRelevantInstincts(workspaceId, query, maxSelect = 4) {
      const allRules = store.listInstincts(workspaceId);
      if (allRules.length <= maxSelect) return allRules;
      const terms = (query.toLowerCase().match(/[a-z0-9_.-]{2,40}/g) ?? []).filter((t) => t.length >= 2);
      return [...allRules]
        .map((instinct, idx) => {
          const lower = instinct.rule.toLowerCase();
          let score = 0;
          for (const term of terms) {
            if (lower.includes(term)) score += 2;
          }
          // Recent user/denial corrections break ties.
          score += Math.max(0, 1 - idx * 0.05);
          return { instinct, score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, maxSelect)
        .map((s) => s.instinct);
    },

    listMcpServers: () => all(`${MCP_SERVER_SELECT} ORDER BY s.name COLLATE NOCASE`).map(rowToMcpServer),

    addMcpServer(input) {
      const id = randomUUID();
      db.prepare("INSERT INTO mcp_servers (id, name, transport, command, args_json, url, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)").run(
        id,
        input.name.trim(),
        input.transport,
        input.command?.trim() || null,
        JSON.stringify(input.args ?? []),
        input.url?.trim() || null,
        ts(),
      );
      return rowToMcpServer(one(`${MCP_SERVER_SELECT} WHERE s.id = ?`, id)!);
    },

    deleteMcpServer: (id) => Number(db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id).changes) > 0,

    recordMcpObservation(serverId, observed) {
      const t = ts();
      const row = one("SELECT * FROM mcp_marks WHERE server_id = ?", serverId);
      if (!row) {
        // Trust on first use: the first successful check pins the mark.
        if (observed.toolsHash === null || observed.tools === null) throw new Error("An MCP server's first mark needs its tool list.");
        db.prepare(
          "INSERT INTO mcp_marks (server_id, launch_hash, tools_hash, tools_json, pinned_at, checked_at, pending_json) VALUES (?, ?, ?, ?, ?, ?, NULL)",
        ).run(serverId, observed.launchHash, observed.toolsHash, JSON.stringify(observed.tools), t, t);
      } else {
        const diff = diffMcpMark(
          {
            launchHash: String(row["launch_hash"]),
            toolsHash: String(row["tools_hash"]),
            tools: parseJson(z.array(McpToolDigest), row["tools_json"], []),
          },
          observed,
        );
        const pending = diff
          ? JSON.stringify({ launchHash: observed.launchHash, toolsHash: observed.toolsHash, tools: observed.tools, diff, seenAt: t })
          : null;
        db.prepare("UPDATE mcp_marks SET checked_at = ?, pending_json = ? WHERE server_id = ?").run(t, pending, serverId);
      }
      const mark = rowToMcpMark(one(`${MCP_SERVER_SELECT} WHERE s.id = ?`, serverId) ?? {});
      if (!mark) throw new Error(`MCP server ${serverId} has no mark after recording.`);
      return mark;
    },

    acceptMcpMark(serverId, reviewed) {
      const server = one("SELECT id FROM mcp_servers WHERE id = ?", serverId);
      if (!server) return undefined;
      const row = one("SELECT * FROM mcp_marks WHERE server_id = ?", serverId);
      const pending = row ? parseJson(PendingMark.nullable(), row["pending_json"], null) : null;
      if (!row || !pending || pending.launchHash !== reviewed.launchHash || pending.toolsHash !== reviewed.toolsHash) return "stale";
      const t = ts();
      if (pending.toolsHash !== null && pending.tools !== null) {
        db.prepare(
          "UPDATE mcp_marks SET launch_hash = ?, tools_hash = ?, tools_json = ?, pinned_at = ?, pending_json = NULL WHERE server_id = ?",
        ).run(pending.launchHash, pending.toolsHash, JSON.stringify(pending.tools), t, serverId);
      } else {
        // The launch changed and the server was not started: pin the new launch; the next check compares its tools.
        db.prepare("UPDATE mcp_marks SET launch_hash = ?, pinned_at = ?, pending_json = NULL WHERE server_id = ?").run(pending.launchHash, t, serverId);
      }
      return rowToMcpServer(one(`${MCP_SERVER_SELECT} WHERE s.id = ?`, serverId)!);
    },

    createTask(input) {
      const id = randomUUID();
      const t = ts();
      db.prepare(
        "INSERT INTO tasks (id, goal, workspace_id, provider, model, roles_json, web_research, review_later, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)",
      ).run(id, input.goal, input.workspaceId, input.provider, input.model, input.roles ? JSON.stringify(input.roles) : null, input.webResearch ? 1 : 0, input.reviewLater ? 1 : 0, t, t);
      return rowToTask(one("SELECT * FROM tasks WHERE id = ?", id)!);
    },
    getTask: (id) => {
      const r = one("SELECT * FROM tasks WHERE id = ?", id);
      return r ? rowToTask(r) : undefined;
    },
    hasWaitingPlan: (id) => one("SELECT 1 AS n FROM tasks WHERE workspace_id = ? AND state = 'awaiting_plan_approval' LIMIT 1", id) !== undefined,
    listTasks: (limit, before) => all(`${SUMMARIES} WHERE updated_at < ? ORDER BY updated_at DESC LIMIT ?`, before ?? "9999", limit).map(rowToSummary),
    listOpenTasks: () => all(`${SUMMARIES} WHERE state NOT IN ('done', 'failed', 'cancelled') ORDER BY updated_at DESC`).map(rowToSummary),
    updateTask(id, patch) {
      const u = buildUpdate("tasks", TASK_COLS, patch, { updated_at: ts() });
      db.prepare(u.sql).run(...u.values, id);
      const r = one("SELECT * FROM tasks WHERE id = ?", id);
      if (!r) throw new Error(`Task ${id} not found`);
      return rowToTask(r);
    },
    replaceSubtasks(taskId, planned) {
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM subtasks WHERE task_id = ?").run(taskId);
        const insert = db.prepare(
          "INSERT INTO subtasks (id, task_id, idx, goal, tools_json, check_json, depends_on_json, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued')",
        );
        planned.forEach((p, i) =>
          insert.run(randomUUID(), taskId, i, p.goal, JSON.stringify(p.tools), JSON.stringify(p.check), JSON.stringify(resolveDependsOn(p.dependsOn, i))),
        );
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      return store.listSubtasks(taskId);
    },
    listSubtasks: (taskId) => all("SELECT * FROM subtasks WHERE task_id = ? ORDER BY idx", taskId).map(rowToSubtask),
    updateSubtask(id, patch) {
      const u = buildUpdate("subtasks", SUBTASK_COLS, patch);
      if (!u.empty) db.prepare(u.sql).run(...u.values, id);
      const r = one("SELECT * FROM subtasks WHERE id = ?", id);
      if (!r) throw new Error(`Subtask ${id} not found`);
      return rowToSubtask(r);
    },
    insertToolCall(input) {
      const id = randomUUID();
      db.prepare(
        "INSERT INTO tool_calls (id, task_id, subtask_id, name, args_json, mutating, status, preview_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(id, input.taskId, input.subtaskId, input.name, JSON.stringify(input.args), input.mutating ? 1 : 0, input.status, JSON.stringify(input.preview), ts());
      return rowToToolCall(one("SELECT * FROM tool_calls WHERE id = ?", id)!);
    },
    updateToolCall(id, patch) {
      const u = buildUpdate("tool_calls", TOOLCALL_COLS, patch);
      if (!u.empty) db.prepare(u.sql).run(...u.values, id);
      const r = one("SELECT * FROM tool_calls WHERE id = ?", id);
      if (!r) throw new Error(`Tool call ${id} not found`);
      return rowToToolCall(r);
    },
    getToolCall: (id) => {
      const r = one("SELECT * FROM tool_calls WHERE id = ?", id);
      return r ? rowToToolCall(r) : undefined;
    },
    recordSnapshot(input) {
      const existing = one("SELECT id FROM task_snapshots WHERE task_id = ? AND rel_path = ?", input.taskId, input.relPath);
      if (existing) return; // preserve the pristine pre-task baseline for 1-click full rollback
      db.prepare(
        "INSERT INTO task_snapshots (id, task_id, subtask_id, rel_path, existed, before_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(randomUUID(), input.taskId, input.subtaskId, input.relPath, input.existed ? 1 : 0, input.beforeContent, ts());
    },
    listSnapshots(taskId) {
      return all("SELECT rel_path, existed, before_content FROM task_snapshots WHERE task_id = ? ORDER BY created_at DESC", taskId).map((r) => ({
        relPath: String(r["rel_path"]),
        existed: r["existed"] === 1,
        // Rows written before snapshots became BLOBs hold UTF-8 text.
        beforeContent: snapshotBytes(r["before_content"]),
      }));
    },
    clearSnapshots(taskId) {
      db.prepare("DELETE FROM task_snapshots WHERE task_id = ?").run(taskId);
    },
    listSetAside: (taskId) =>
      (taskId === undefined
        ? all(`SELECT * FROM tool_calls WHERE ${IN_REVIEW} ORDER BY created_at, rowid`)
        : all(`SELECT * FROM tool_calls WHERE ${IN_REVIEW} AND task_id = ? ORDER BY created_at, rowid`, taskId)
      ).map(rowToToolCall),
    listToolCalls: (taskId) => all("SELECT * FROM tool_calls WHERE task_id = ? ORDER BY created_at, rowid", taskId).map(rowToToolCall),
    countSetAside: () => Number((one(`SELECT COUNT(*) AS n FROM tool_calls WHERE ${IN_REVIEW}`) ?? { n: 0 })["n"]),
    recordRunEmails(taskId, account, emails) {
      const insert = db.prepare("INSERT OR IGNORE INTO run_emails (task_id, account, message_id, sender, subject, date) VALUES (?, ?, ?, ?, ?, ?)");
      for (const m of emails) insert.run(taskId, account, m.id, m.from, m.subject, m.date);
    },
    listRunEmails: (taskId) =>
      all("SELECT account, message_id AS id, sender AS \"from\", subject, date FROM run_emails WHERE task_id = ? ORDER BY date DESC, message_id", taskId).map((r) => RunEmail.parse({ ...r })),
    markOpened(taskId) {
      db.prepare("UPDATE tasks SET opened_at = ? WHERE id = ? AND opened_at IS NULL AND state IN ('done', 'failed')").run(ts(), taskId);
    },
    activeGoals: () =>
      all("SELECT goal FROM tasks WHERE state IN ('draft', 'planning', 'running', 'awaiting_tool_approval', 'verifying') ORDER BY created_at DESC").map((r) => String(r["goal"])),
    countPendingApprovals: () =>
      Number(
        (one("SELECT (SELECT COUNT(*) FROM tool_calls WHERE status = 'pending_approval') + (SELECT COUNT(*) FROM tasks WHERE state = 'awaiting_plan_approval') AS n") ?? { n: 0 })["n"],
      ),
    view(taskId) {
      const task = store.getTask(taskId);
      if (!task) return undefined;
      const canRevert = one("SELECT 1 AS n FROM task_snapshots WHERE task_id = ? LIMIT 1", taskId) !== undefined;
      const instincts = store.selectRelevantInstincts(task.workspaceId, task.goal, 4).map((i) => i.rule);
      const container = store.getWorkspace(task.workspaceId)?.container;
      return {
        task,
        subtasks: store.listSubtasks(taskId),
        // The newest 100, and whatever still waits for review however long ago the run set it aside.
        toolCalls: all(
          "SELECT * FROM tool_calls WHERE task_id = ?1 AND (status = 'set_aside' OR rowid IN (SELECT rowid FROM tool_calls WHERE task_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 100)) ORDER BY created_at, rowid",
          taskId,
        ).map(rowToToolCall),
        ...(canRevert ? { canRevert: true } : {}),
        ...(instincts.length > 0 ? { instinctsApplied: instincts } : {}),
        ...(container ? { container } : {}),
      };
    },
    recoverInterrupted() {
      const reason = "Interrupted: the server stopped while this was running.";
      // A label change or draft waiting for an answer only needs the mailbox, not the run: keep it for the review.
      // One the user was approving in the review when the server stopped goes back there too.
      db.prepare(
        `UPDATE tool_calls SET status = 'set_aside' WHERE name IN (${REVIEWABLE})
           AND task_id IN (SELECT t.id FROM tasks t JOIN workspaces w ON w.id = t.workspace_id WHERE w.sensitive = 0
             AND (tool_calls.status = 'pending_approval' OR (tool_calls.status = 'running' AND tool_calls.decided_at IS NULL)))`,
      ).run();
      db.prepare("UPDATE tool_calls SET status = 'denied', deny_reason = ? WHERE status IN ('pending_approval', 'running', 'approved')").run(reason);
      db.prepare("UPDATE subtasks SET state = 'failed', error = ? WHERE state IN ('running', 'blocked_on_approval', 'deferred')").run(reason);
      return Number(
        db.prepare("UPDATE tasks SET state = 'failed', error = ?, stage = NULL, updated_at = ? WHERE state IN ('planning', 'running', 'awaiting_tool_approval', 'verifying')").run(reason, ts()).changes,
      );
    },
  };
  return store;
}
