import { z } from "zod";
import { ContainerEnvironment, ContainerProblem } from "./containers.ts";
import { ProviderId } from "./schemas.ts";
import { UsualLabels } from "./triage.ts";
import { SUBTASK_TRANSITIONS, TASK_TRANSITIONS, type SubtaskState, type TaskState } from "./lifecycle.ts";

/**
 * Delegation contracts. Rules from the research PDFs:
 * - single-step subtasks: splitting multi-step instructions raised small-model accuracy 56% ([MI] p.2)
 * - at most 4 tools per step (≤5–10 per turn, [MS] p.26)
 * - reasoning key first, answer keys after it ([MI] p.12)
 * - deterministic acceptance checks, never model self-review ([MI] p.2, p.15)
 */
export const MAX_SUBTASKS = 8;
export const MAX_TOOLS_PER_SUBTASK = 4;
export const MAX_TOOL_ITERATIONS = 8;
export const SUBTASK_TOKEN_BUDGET = 20_000;

export const TaskId = z.string().uuid().brand<"TaskId">();
export type TaskId = z.infer<typeof TaskId>;
export const SubtaskId = z.string().uuid().brand<"SubtaskId">();
export type SubtaskId = z.infer<typeof SubtaskId>;
export const ToolCallId = z.string().uuid().brand<"ToolCallId">();
export type ToolCallId = z.infer<typeof ToolCallId>;
export const WorkspaceId = z.string().uuid().brand<"WorkspaceId">();
export type WorkspaceId = z.infer<typeof WorkspaceId>;

export const AcceptanceCheck = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("file_exists"), path: z.string().min(1).max(400) }),
  z.strictObject({ kind: z.literal("file_contains"), path: z.string().min(1).max(400), needle: z.string().min(1).max(400) }),
  z.strictObject({ kind: z.literal("json_valid"), path: z.string().min(1).max(400) }),
  z.strictObject({ kind: z.literal("command"), argv: z.array(z.string().max(400)).min(1).max(20) }),
]);
export type AcceptanceCheck = z.infer<typeof AcceptanceCheck>;

export const PlannedSubtask = z.strictObject({
  goal: z.string().trim().min(3).max(600),
  tools: z.array(z.string().max(64)).max(MAX_TOOLS_PER_SUBTASK),
  check: AcceptanceCheck,
  /** 1-based numbers of earlier steps this one needs. Omitted means "every earlier step". */
  dependsOn: z.array(z.number().int().min(1).max(MAX_SUBTASKS)).max(MAX_SUBTASKS).optional(),
});
export type PlannedSubtask = z.infer<typeof PlannedSubtask>;

/** Exactly what the planner model must return (also used to build its JSON schema). */
export const Plan = z.strictObject({
  reasoning: z.string().max(4000),
  subtasks: z.array(PlannedSubtask).min(1).max(MAX_SUBTASKS),
});
export type Plan = z.infer<typeof Plan>;

/** Tools whose output is content the model didn't write (files, emails, MCP results): the prompt-injection surface. */
const UNTRUSTED_INGEST_TOOLS: ReadonlySet<string> = new Set(["fs_read", "fs_search", "folder_search", "fs_list", "gmail_search", "gmail_read", "web_search", "web_read"]);
/**
 * Tools that can carry data toward other people: shell (curl, git push…), any MCP tool, and gmail_draft, which stages
 * text addressed to anyone in the user's mailbox (one click from sent).
 */
// web_search and web_read send the query or address off the machine.
const EGRESS_TOOLS: ReadonlySet<string> = new Set(["shell", "gmail_draft", "web_search", "web_read"]);
const isMcpTool = (t: string) => t.startsWith("mcp__");

/**
 * How a tool affects the lethal-trifecta check. The server's tool registry declares the same two flags per tool,
 * and a test asserts they agree, so a new tool can't be added without classifying it here.
 */
export function classifyToolRisk(name: string): { readonly ingestsUntrusted: boolean; readonly egress: boolean } {
  return { ingestsUntrusted: UNTRUSTED_INGEST_TOOLS.has(name) || isMcpTool(name), egress: EGRESS_TOOLS.has(name) || isMcpTool(name) };
}

export interface PlanRisk {
  readonly trifecta: boolean;
  readonly ingestTools: readonly string[];
  readonly egressTools: readonly string[];
}

/**
 * Flags the "lethal trifecta" in a plan: a run that reads untrusted content (workspace files, MCP output) while
 * also holding a tool that can send data out. Injected text read in step 1 could then steer step 3 into
 * exfiltration. Every such call still hits the Approval Gate; this flags the combination before the run starts.
 */
export function assessPlanRisk(plan: Plan): PlanRisk {
  const tools = new Set(plan.subtasks.flatMap((s) => s.tools));
  const ingest = [...tools].filter((t) => classifyToolRisk(t).ingestsUntrusted);
  const egress = [...tools].filter((t) => classifyToolRisk(t).egress);
  if (plan.subtasks.some((s) => s.check.kind === "command")) egress.push("check command");
  return { trifecta: ingest.length > 0 && egress.length > 0, ingestTools: ingest.sort(), egressTools: [...new Set(egress)].sort() };
}

/** The structured result of one subtask (second, schema-only pass, [MS] p.27). */
export const SubtaskReport = z.strictObject({
  reasoning: z.string().max(2000),
  outcome: z.enum(["completed", "blocked"]),
  summary: z.string().max(2000),
});
export type SubtaskReport = z.infer<typeof SubtaskReport>;

export const TaskStateSchema = z.enum(Object.keys(TASK_TRANSITIONS) as [TaskState, ...TaskState[]]);
export const SubtaskStateSchema = z.enum(Object.keys(SUBTASK_TRANSITIONS) as [SubtaskState, ...SubtaskState[]]);

export const Workspace = z.strictObject({
  id: WorkspaceId,
  name: z.string(),
  path: z.string(),
  readOnly: z.boolean(),
  /** Every tool call, reads included, waits at the Approval Gate, and the folder is never indexed for RAG. */
  sensitive: z.boolean().default(false),
  /** Commands run in a container with this environment instead of on the PC (ADR-0034). Null = on the PC. */
  container: ContainerEnvironment.nullable().default(null),
  createdAt: z.string(),
  indexedChunks: z.number().int().nonnegative().optional(),
  indexedAt: z.string().nullable().optional(),
});
export type Workspace = z.infer<typeof Workspace>;

/** Discrete, dynamically routed workspace rules (Prompt Codebook Optimization / ACE, [MI] p.10–11). */
export const WorkspaceInstinct = z.strictObject({
  id: z.string().uuid(),
  workspaceId: WorkspaceId,
  rule: z.string().trim().min(3).max(400),
  source: z.enum(["user", "denial", "gate_edit"]),
  createdAt: z.string(),
});
export type WorkspaceInstinct = z.infer<typeof WorkspaceInstinct>;

/** What differs between a server's pinned Assay Mark and what it presented on a later check. */
export const McpMarkDiff = z.strictObject({
  launchChanged: z.boolean(),
  added: z.array(z.string()),
  removed: z.array(z.string()),
  changed: z.array(z.string()),
});
export type McpMarkDiff = z.infer<typeof McpMarkDiff>;

/**
 * Assay Mark: the fingerprint pinned on a server's first successful check (sha256 of how it is launched, and of its
 * sorted tool list). A later check that differs quarantines the server's tools until the user accepts the new mark.
 */
export const McpServerMark = z.strictObject({
  state: z.enum(["pinned", "changed"]),
  launchHash: z.string(),
  toolsHash: z.string(),
  pinnedAt: z.string(),
  checkedAt: z.string(),
  /** Set while state is "changed": the observed mark awaiting review. `toolsHash` is null when the launch changed (not started). */
  pending: z
    .strictObject({ launchHash: z.string(), toolsHash: z.string().nullable(), diff: McpMarkDiff, seenAt: z.string() })
    .nullable(),
});
export type McpServerMark = z.infer<typeof McpServerMark>;

/** Pluggable MCP server definition (stdio or Streamable HTTP, research G12). */
export const McpServerConfig = z.strictObject({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(80),
  transport: z.enum(["stdio", "http"]),
  command: z.string().max(400).nullable(),
  args: z.array(z.string().max(400)),
  url: z.string().max(400).nullable(),
  enabled: z.boolean(),
  createdAt: z.string(),
  /** Null until the server's first successful check. */
  mark: McpServerMark.nullable(),
});
export type McpServerConfig = z.infer<typeof McpServerConfig>;

export const McpToolInfo = z.strictObject({
  serverId: z.string().uuid(),
  serverName: z.string(),
  qualifiedName: z.string(),
  name: z.string(),
  description: z.string(),
  parameters: z.record(z.string(), z.unknown()),
});
export type McpToolInfo = z.infer<typeof McpToolInfo>;

/** One engine + model pair. */
export const ModelRef = z.strictObject({ provider: ProviderId, model: z.string().min(1).max(200) });
export type ModelRef = z.infer<typeof ModelRef>;

/**
 * Gear Train roles (research 2.1). The task's own provider/model is the planner. Steps run on the worker
 * (fast, small); steps that fail their check twice, report blocked, loop or hit the iteration cap are queued
 * and run together on the escalation model, so the large model is loaded once rather than once per step.
 */
export const ModelRoles = z.strictObject({
  worker: ModelRef.optional(),
  escalation: ModelRef.optional(),
});
export type ModelRoles = z.infer<typeof ModelRoles>;

export const Task = z.strictObject({
  id: TaskId,
  goal: z.string(),
  workspaceId: WorkspaceId,
  provider: ProviderId,
  model: z.string(),
  roles: ModelRoles.nullable().default(null),
  /** The task may search the web and read pages, each call approved by the user (ADR-0014). */
  webResearch: z.boolean().default(false),
  /** Label changes and drafts are set aside for one review at the end (scheduled runs, ADR-0030). */
  reviewLater: z.boolean().optional(),
  state: TaskStateSchema,
  plan: Plan.nullable(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  stage: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof Task>;

export const Subtask = z.strictObject({
  id: SubtaskId,
  taskId: TaskId,
  index: z.number().int().nonnegative(),
  goal: z.string(),
  tools: z.array(z.string()),
  check: AcceptanceCheck,
  /** 0-based indexes of the steps this one waits for. */
  dependsOn: z.array(z.number().int().nonnegative()).default([]),
  state: SubtaskStateSchema,
  /** The model that ran (or is running) this step. */
  model: z.string().nullable().default(null),
  escalated: z.boolean().default(false),
  escalationReason: z.string().nullable().default(null),
  /** The worker's confidence in its report, exp(mean token log-probability), when the engine returned logprobs. */
  confidence: z.number().min(0).max(1).nullable().default(null),
  iterations: z.number().int().nonnegative(),
  tokensUsed: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  summary: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});
export type Subtask = z.infer<typeof Subtask>;

/** set_aside: proposed by a scheduled run and kept for the user's review; nothing has happened yet (ADR-0030). */
export const ToolCallStatus = z.enum(["pending_approval", "set_aside", "approved", "denied", "running", "done", "failed"]);
export type ToolCallStatus = z.infer<typeof ToolCallStatus>;

/** What the user sees before approving a mutating call: the exact change or command. */
export const ToolPreview = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("write"),
    path: z.string(),
    workspace: z.string(),
    diff: z.string(),
    added: z.number().int(),
    removed: z.number().int(),
    isNew: z.boolean(),
    proposedContent: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("command"),
    argv: z.array(z.string()),
    cwd: z.string(),
    timeoutMs: z.number().int(),
    /** Set when it runs in a container instead of on the PC (ADR-0034). `problem`: why it can't start yet. */
    container: z.strictObject({ environment: ContainerEnvironment, internet: z.boolean(), problem: ContainerProblem.nullable() }).optional(),
  }),
  z.strictObject({ kind: z.literal("mcp"), server: z.string(), tool: z.string(), argsJson: z.string() }),
  z.strictObject({
    kind: z.literal("email_draft"),
    account: z.string(),
    to: z.array(z.string()),
    cc: z.array(z.string()),
    subject: z.string(),
    body: z.string(),
    /** Subject of the email this draft replies to, when it joins a thread. */
    inReplyTo: z.string().nullable(),
    /** Recipients who weren't on the email being answered (every recipient for a new conversation). */
    newRecipients: z.array(z.string()),
    /** The newest message in the conversation, when it came after the email this draft answers. */
    newer: z.strictObject({ id: z.string(), from: z.string(), date: z.string() }).optional(),
  }),
  /** A web search or page read (ADR-0014): exactly what leaves the machine, approved before it does. */
  z.strictObject({
    kind: z.literal("web"),
    action: z.enum(["search", "read"]),
    source: z.string().nullable(),
    query: z.string().nullable(),
    url: z.string().nullable(),
  }),
  /** A Gmail read or search, shown at the gate in sensitive workspaces so the user sees what will be read. */
  z.strictObject({
    kind: z.literal("email_read"),
    account: z.string(),
    query: z.string().nullable(),
    messages: z.array(z.strictObject({ id: z.string(), from: z.string(), subject: z.string() })),
  }),
  z.strictObject({
    kind: z.literal("email_labels"),
    account: z.string(),
    messages: z.array(z.strictObject({ id: z.string(), from: z.string(), subject: z.string() })),
    add: z.array(z.string()),
    remove: z.array(z.string()),
    /** Labels that don't exist yet and will be created. */
    created: z.array(z.string()),
    /** What the user usually does with these emails. Absent where nothing is learned (sensitive folders). */
    usual: z.array(UsualLabels).optional(),
  }),
  z.strictObject({ kind: z.literal("none") }),
]);
export type ToolPreview = z.infer<typeof ToolPreview>;

export const ToolCallRecord = z.strictObject({
  id: ToolCallId,
  taskId: TaskId,
  subtaskId: SubtaskId,
  name: z.string(),
  args: z.record(z.string(), z.unknown()),
  mutating: z.boolean(),
  status: ToolCallStatus,
  preview: ToolPreview,
  output: z.string().nullable(),
  denyReason: z.string().nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  editedByUser: z.boolean().optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecord>;

/**
 * Text other people wrote that a run has taken in before an action: emails, web pages and results, MCP output.
 * The user's own workspace files don't count. Shown on the Approval Gate so the user can judge whether an action
 * is what they asked for or something that text asked for. Reading any of it except web search results also turns
 * plan-approved searches back into asked-for ones (server/src/delegation.ts).
 */
export interface OutsideContent {
  /** Emails opened in full: sender and subject. */
  readonly emails: readonly { readonly from: string; readonly subject: string }[];
  readonly mailSearches: number;
  /** Web pages read (addresses). */
  readonly pages: readonly string[];
  readonly webSearches: number;
  /** MCP tools whose output the run used. */
  readonly mcpTools: readonly string[];
}

const OUTSIDE_TOOLS: ReadonlySet<string> = new Set(["gmail_search", "gmail_read", "web_search", "web_read"]);
export const isOutsideContentTool = (name: string): boolean => OUTSIDE_TOOLS.has(name) || isMcpTool(name);

/** Outside content taken in by finished calls before `beforeId` (every finished call when omitted); null when none. */
export function outsideContentBefore(calls: readonly ToolCallRecord[], beforeId?: string): OutsideContent | null {
  const end = beforeId === undefined ? calls.length : calls.findIndex((c) => c.id === beforeId);
  const done = calls.slice(0, end < 0 ? calls.length : end).filter((c) => c.status === "done" && isOutsideContentTool(c.name));
  if (done.length === 0) return null;
  const emails = new Map<string, { from: string; subject: string }>();
  const pages = new Set<string>();
  const mcpTools = new Set<string>();
  let mailSearches = 0;
  let webSearches = 0;
  for (const c of done) {
    if (c.name === "gmail_search") mailSearches++;
    else if (c.name === "web_search") webSearches++;
    else if (c.name === "gmail_read") {
      const m = c.preview.kind === "email_read" ? c.preview.messages[0] : undefined;
      const id = typeof c.args["id"] === "string" ? c.args["id"] : c.id;
      emails.set(id, { from: m?.from ?? "unknown sender", subject: m?.subject ?? "(subject not shown)" });
    } else if (c.name === "web_read") {
      const url = c.preview.kind === "web" ? c.preview.url : null;
      pages.add(url ?? (typeof c.args["url"] === "string" ? c.args["url"] : "a web page"));
    } else mcpTools.add(c.preview.kind === "mcp" ? `${c.preview.server} · ${c.preview.tool}` : c.name);
  }
  return { emails: [...emails.values()], mailSearches, pages: [...pages], webSearches, mcpTools: [...mcpTools] };
}

export const TaskView = z.strictObject({
  task: Task,
  subtasks: z.array(Subtask),
  toolCalls: z.array(ToolCallRecord),
  canRevert: z.boolean().optional(),
  revertedFiles: z.array(z.string()).optional(),
  instinctsApplied: z.array(z.string()).optional(),
  /** The container the folder's commands run in; absent when they run on the PC. */
  container: ContainerEnvironment.optional(),
});
export type TaskView = z.infer<typeof TaskView>;

// ---------- API bodies ----------
export const CreateTaskBody = z.strictObject({
  goal: z.string().trim().min(3, "Describe the task in a few words").max(4000),
  workspaceId: WorkspaceId,
  provider: ProviderId,
  model: z.string().min(1).max(200),
  roles: ModelRoles.optional(),
  webResearch: z.boolean().optional(),
});
export const EditPlanBody = z.strictObject({ plan: Plan });
/**
 * searchesWithoutAsking: a web-research plan's web_search calls run without a gate (each is still shown in the run).
 * Allowed only when the plan reads nothing private (no file, email or MCP reads) in a non-sensitive folder (ADR-0014).
 */
export const ApprovePlanBody = z.strictObject({ searchesWithoutAsking: z.boolean().optional() });
export type ApprovePlanBody = z.infer<typeof ApprovePlanBody>;

/** Why a plan can't let its searches skip approval, or null when it can. */
export function searchesWithoutAskingBlocker(plan: Plan, opts: { webResearch: boolean; sensitive: boolean }): string | null {
  if (!opts.webResearch) return "This task wasn't started with web research.";
  if (opts.sensitive) return "This folder is marked sensitive, so every step asks.";
  const tools = new Set(plan.subtasks.flatMap((s) => s.tools));
  if (!tools.has("web_search")) return "This plan doesn't search the web.";
  const privateReads = [...tools].filter((t) => t !== "web_search" && t !== "web_read" && classifyToolRisk(t).ingestsUntrusted);
  if (privateReads.length) return "This plan also reads your files or email, so each search keeps asking: a search could carry that text out.";
  return null;
}
export const DecideToolCallBody = z.discriminatedUnion("decision", [
  z.strictObject({
    decision: z.literal("approve"),
    /** Email labels: the user ticked that these are right and should be remembered. A plain approval teaches nothing. */
    rememberLabels: z.boolean().optional(),
  }),
  z.strictObject({
    decision: z.literal("edit"),
    args: z.record(z.string(), z.unknown()),
    saveInstinct: z.string().trim().min(3).max(400).optional(),
  }),
  z.strictObject({
    decision: z.literal("deny"),
    reason: z.string().trim().max(500).optional(),
    saveInstinct: z.string().trim().min(3).max(400).optional(),
  }),
]);
export type DecideToolCallBody = z.infer<typeof DecideToolCallBody>;

export const CreateWorkspaceBody = z.strictObject({
  path: z.string().trim().min(3).max(500),
  name: z.string().trim().max(80).optional(),
  readOnly: z.boolean().optional(),
  sensitive: z.boolean().optional(),
});

export const UpdateWorkspaceBody = z.strictObject({ container: ContainerEnvironment.nullable() });

export const CreateInstinctBody = z.strictObject({
  rule: z.string().trim().min(3).max(400),
});

export const CreateMcpServerBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  transport: z.enum(["stdio", "http"]),
  command: z.string().trim().max(400).optional(),
  args: z.array(z.string().max(400)).max(30).optional(),
  url: z.string().trim().url().max(400).optional(),
});

/** Accepting a changed mark names the exact pending mark the user reviewed, so a further change can't ride along. */
export const AcceptMcpMarkBody = z.strictObject({
  launchHash: z.string().regex(/^[0-9a-f]{64}$/),
  toolsHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});

export const TaskSummary = Task.pick({ id: true, goal: true, state: true, updatedAt: true }).extend({
  /** Label changes and drafts it set aside that the user hasn't decided yet. */
  toReview: z.number().int().positive().optional(),
});
export type TaskSummary = z.infer<typeof TaskSummary>;
