import { z } from "zod";
import {
  BenchCaseInfo,
  BenchStreamEvent,
  CatalogEntry,
  ChatStreamEvent,
  Conversation,
  Download,
  EngineStatus,
  ErrorEnvelope,
  IntelRadarReport,
  McpServerConfig,
  McpToolInfo,
  ProviderStatus,
  StoredMessage,
  Task,
  TaskSummary,
  TaskView,
  Workspace,
  WorkspaceInstinct,
  CalibrationStats,
  Certificate,
  GoldenCase,
  GoldenRun,
  GoldenStreamEvent,
  HorologistStreamEvent,
  MovementProfile,
  ProfileOverride,
  type CreateGoldenCaseBody,
  type ProfileProposal,
  type RunHorologistBody,
  type ConversationId,
  type DecideToolCallBody,
  type IntelTaskCategory,
  type ModelRoles,
  type Plan,
  type RunBenchBody,
  type ScanIntelBody,
  type SendMessageBody,
} from "@co/core";

import { drainSseFrames, parseJsonFrames } from "../lib/sse.ts";

const DEFAULT_TIMEOUT_MS = 15_000;

export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const OFFLINE_MESSAGE = "Can't reach the Clockwork server. Check that it's running, then try again.";

async function toApiError(res: Response): Promise<ApiError> {
  const body: unknown = await res.json().catch(() => null);
  const env = ErrorEnvelope.safeParse(body);
  if (env.success) return new ApiError(env.data.code, env.data.message, res.status);
  return new ApiError("internal", `The server answered with an unexpected error (${res.status}).`, res.status);
}

async function request<S extends z.ZodType>(
  path: string,
  schema: S,
  init: { method?: string; body?: unknown; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<z.output<S>> {
  const signal = AbortSignal.any([init.signal ?? new AbortController().signal, AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      signal,
      ...(init.body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) } : {}),
    });
  } catch (err) {
    if (init.signal?.aborted) throw err;
    if (err instanceof DOMException && err.name === "TimeoutError") throw new ApiError("timeout", "The server took too long to answer.", 0);
    throw new ApiError("offline", OFFLINE_MESSAGE, 0);
  }
  if (!res.ok) throw await toApiError(res);
  if (res.status === 204) return schema.parse(undefined);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) throw new ApiError("internal", "The server sent data this version of the app doesn't understand.", res.status);
  return parsed.data;
}

const Empty = z.undefined();
const CatalogItemSchema = z.object({
  entry: CatalogEntry,
  fitsGpu: z.boolean(),
  installed: z.boolean(),
  fitLabel: z.string(),
});

export const api = {
  session: () => request("/api/session", z.object({ authRequired: z.boolean(), authenticated: z.boolean() })),
  signIn: (token: string) => request("/api/session", Empty, { method: "POST", body: { token } }),
  engines: (refresh = false) =>
    request(`/api/engines${refresh ? "?refresh=1" : ""}`, z.object({ engines: z.array(ProviderStatus) }), { timeoutMs: 20_000 }),
  catalog: () => request("/api/catalog", z.object({ items: z.array(CatalogItemSchema) })),
  applyCoTenancyShield: () =>
    request("/api/engines/co-tenancy", z.object({ adjustedProcesses: z.number(), affinityMaskHex: z.string(), message: z.string() }), {
      method: "POST",
    }),
  conversations: (limit = 100) =>
    request(`/api/conversations?limit=${limit}`, z.object({ conversations: z.array(Conversation), nextBefore: z.string().nullable() })),
  createConversation: () => request("/api/conversations", z.object({ conversation: Conversation }), { method: "POST", body: {} }),
  deleteConversation: (id: ConversationId) => request(`/api/conversations/${id}`, Empty, { method: "DELETE" }),
  workspaces: () => request("/api/workspaces", z.object({ workspaces: z.array(Workspace) })),
  addWorkspace: (path: string, readOnly: boolean, sensitive = false) =>
    request("/api/workspaces", z.object({ workspace: Workspace }), { method: "POST", body: { path, readOnly, sensitive } }),
  removeWorkspace: (id: string) => request(`/api/workspaces/${id}`, Empty, { method: "DELETE" }),
  indexWorkspace: (id: string) =>
    request(
      `/api/workspaces/${id}/index`,
      z.object({ workspace: Workspace, filesIndexed: z.number(), chunksIndexed: z.number(), embedded: z.boolean() }),
      // Large workspaces with embeddings can take minutes while the GPU is shared; cancelling keeps the old index.
      { method: "POST", timeoutMs: 600_000 },
    ),
  instincts: (workspaceId: string) =>
    request(`/api/workspaces/${workspaceId}/instincts`, z.object({ instincts: z.array(WorkspaceInstinct) })),
  addInstinct: (workspaceId: string, rule: string) =>
    request(`/api/workspaces/${workspaceId}/instincts`, z.object({ instinct: WorkspaceInstinct }), { method: "POST", body: { rule } }),
  deleteInstinct: (id: string) => request(`/api/instincts/${id}`, Empty, { method: "DELETE" }),
  mcpServers: (discover = false) =>
    request(
      discover ? "/api/mcp/servers/discover" : "/api/mcp/servers",
      z.object({ servers: z.array(McpServerConfig), tools: z.array(McpToolInfo) }),
      discover ? { method: "POST", timeoutMs: 35_000 } : { timeoutMs: 35_000 },
    ),
  addMcpServer: (body: { name: string; transport: "stdio" | "http"; command?: string; args?: string[]; url?: string }) =>
    request("/api/mcp/servers", z.object({ server: McpServerConfig }), { method: "POST", body }),
  deleteMcpServer: (id: string) => request(`/api/mcp/servers/${id}`, Empty, { method: "DELETE" }),
  /** Accepts the changed mark the user reviewed (its exact hashes), lifting the quarantine on the server's tools. */
  acceptMcpMark: (id: string, reviewed: { launchHash: string; toolsHash: string | null }) =>
    request(`/api/mcp/servers/${id}/mark/accept`, z.object({ server: McpServerConfig }), { method: "POST", body: reviewed }),
  tasks: () => request("/api/tasks?limit=50", z.object({ tasks: z.array(TaskSummary) })),
  createTask: (body: { goal: string; workspaceId: string; provider: string; model: string; roles?: ModelRoles }) =>
    request("/api/tasks", z.object({ task: Task }), { method: "POST", body }),
  /** Pins a finished run's plan as a golden test case. */
  pinTaskAsCase: (taskId: string) => request(`/api/golden/pin-task/${taskId}`, z.object({ case: GoldenCase }), { method: "POST" }),
  editPlan: (id: string, plan: Plan) => request(`/api/tasks/${id}/plan`, TaskView, { method: "PUT", body: { plan } }),
  approvePlan: (id: string) => request(`/api/tasks/${id}/approve`, Empty, { method: "POST" }),
  cancelTask: (id: string) => request(`/api/tasks/${id}/cancel`, Empty, { method: "POST" }),
  replanTask: (id: string) => request(`/api/tasks/${id}/replan`, z.object({ task: Task }), { method: "POST" }),
  revertTask: (id: string) =>
    request(`/api/tasks/${id}/revert`, z.object({ revertedFiles: z.array(z.string()), view: TaskView }), { method: "POST" }),
  decide: (toolCallId: string, decision: DecideToolCallBody) =>
    request(`/api/tool-calls/${toolCallId}/decision`, Empty, { method: "POST", body: decision }),
  startEngine: (id: string) => request(`/api/engines/${id}/start`, z.object({ engines: z.array(ProviderStatus) }), { method: "POST", timeoutMs: 40_000 }),
  startDownload: (provider: string, model: string) => request("/api/downloads", z.object({ download: Download }), { method: "POST", body: { provider, model } }),
  cancelDownload: (id: string) => request(`/api/downloads/${id}/cancel`, Empty, { method: "POST" }),
  messages: (id: ConversationId, signal?: AbortSignal) =>
    request(`/api/conversations/${id}/messages`, z.object({ conversation: Conversation, messages: z.array(StoredMessage) }), signal ? { signal } : {}),
  benchCases: () => request("/api/bench/cases", z.object({ cases: z.array(BenchCaseInfo) })),
  goldenCases: () => request("/api/golden/cases", z.object({ cases: z.array(GoldenCase) })),
  createGoldenCase: (body: CreateGoldenCaseBody) => request("/api/golden/cases", z.object({ case: GoldenCase }), { method: "POST", body }),
  deleteGoldenCase: (id: string) => request(`/api/golden/cases/${id}`, Empty, { method: "DELETE" }),
  goldenRuns: (ref?: { provider: string; model: string }) =>
    request(
      `/api/golden/runs${ref ? `?provider=${encodeURIComponent(ref.provider)}&model=${encodeURIComponent(ref.model)}` : ""}`,
      z.object({ runs: z.array(GoldenRun) }),
    ),
  certificates: () => request("/api/golden/certificates", z.object({ certificates: z.array(Certificate) })),
  regulator: () => request("/api/regulator", z.object({ models: z.array(CalibrationStats) })),
  profiles: () => request("/api/profiles", z.object({ profiles: z.array(MovementProfile), overrides: z.array(ProfileOverride) })),
  removeProfileOverride: (model: string) => request(`/api/profiles/overrides/${encodeURIComponent(model)}`, Empty, { method: "DELETE" }),
  acceptProposal: (model: string, proposal: ProfileProposal) =>
    request("/api/horologist/accept", z.object({ override: ProfileOverride }), { method: "POST", body: { model, proposal } }),
  intelLatest: (task?: IntelTaskCategory) =>
    request(`/api/intel/latest${task ? `?task=${encodeURIComponent(task)}` : ""}`, z.object({ report: IntelRadarReport.nullable() })),
  scanIntel: (body: ScanIntelBody, signal?: AbortSignal) =>
    request("/api/intel/scan", z.object({ report: IntelRadarReport }), {
      method: "POST",
      body,
      timeoutMs: 25_000,
      ...(signal ? { signal } : {}),
    }),
};

/** POSTs a message and feeds each server-sent event to `onEvent`. Aborting `signal` stops generation on the GPU. */
export async function streamMessage(
  conversationId: ConversationId,
  body: SendMessageBody,
  onEvent: (event: ChatStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/conversations/${conversationId}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) return;
    throw new ApiError("offline", OFFLINE_MESSAGE, 0);
  }
  if (!res.ok || !res.body) throw await toApiError(res);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const { data, rest } = drainSseFrames(buffer + value);
      buffer = rest;
      for (const raw of parseJsonFrames(data)) {
        const parsed = ChatStreamEvent.safeParse(raw);
        if (parsed.success) onEvent(parsed.data);
      }
    }
  } catch {
    if (signal.aborted) return;
    throw new ApiError("offline", "The connection to the server dropped while the reply was streaming.", 0);
  }
}

/** Streams an A/B Local Intelligence Lab benchmark run. */
export async function streamBenchRun(
  body: RunBenchBody,
  onEvent: (event: BenchStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch("/api/bench/run", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    if (signal.aborted) return;
    throw new ApiError("offline", OFFLINE_MESSAGE, 0);
  }
  if (!res.ok || !res.body) throw await toApiError(res);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const { data, rest } = drainSseFrames(buffer + value);
      buffer = rest;
      for (const raw of parseJsonFrames(data)) {
        const parsed = BenchStreamEvent.safeParse(raw);
        if (parsed.success) onEvent(parsed.data);
      }
    }
  } catch {
    if (signal.aborted) return;
    throw new ApiError("offline", "The connection to the server dropped during the benchmark.", 0);
  }
}

/** POSTs `body` and feeds each parsed server-sent event to `onEvent`; frames the schema rejects are skipped. */
async function postSse<S extends z.ZodType>(
  path: string,
  body: unknown,
  schema: S,
  onEvent: (event: z.output<S>) => void,
  signal: AbortSignal,
  droppedMessage: string,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  } catch {
    if (signal.aborted) return;
    throw new ApiError("offline", OFFLINE_MESSAGE, 0);
  }
  if (!res.ok || !res.body) throw await toApiError(res);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const { data, rest } = drainSseFrames(buffer + value);
      buffer = rest;
      for (const raw of parseJsonFrames(data)) {
        const parsed = schema.safeParse(raw);
        if (parsed.success) onEvent(parsed.data);
      }
    }
  } catch {
    if (signal.aborted) return;
    throw new ApiError("offline", droppedMessage, 0);
  }
}

/** Runs the golden set (or some of its cases) on one model, case by case. */
export function streamGoldenRun(
  body: { provider: string; model: string; caseIds?: string[] },
  onEvent: (event: GoldenStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  return postSse("/api/golden/run", body, GoldenStreamEvent, onEvent, signal, "The connection to the server dropped during the run.");
}

/** Runs the Horologist: a baseline, then each candidate prompt adjustment against the same cases. */
export function streamHorologist(body: RunHorologistBody, onEvent: (event: HorologistStreamEvent) => void, signal: AbortSignal): Promise<void> {
  return postSse("/api/horologist/run", body, HorologistStreamEvent, onEvent, signal, "The connection to the server dropped while tuning.");
}

/** Subscribes to live engine status. EventSource reconnects by itself after drops. */
export function subscribeEngineStatus(onStatus: (status: EngineStatus) => void, onConnection: (connected: boolean) => void): () => void {
  const source = new EventSource("/api/engine/stream", { withCredentials: true });
  source.onopen = () => onConnection(true);
  source.onerror = () => onConnection(false);
  source.onmessage = (e: MessageEvent<string>) => {
    try {
      const parsed = EngineStatus.safeParse(JSON.parse(e.data));
      if (parsed.success) onStatus(parsed.data);
    } catch {
      // ignore a malformed frame; the next one replaces it
    }
  };
  return () => source.close();
}

/** Live view of one run. EventSource reconnects by itself. */
export function subscribeTask(id: string, onView: (view: TaskView) => void, onConnection: (connected: boolean) => void): () => void {
  const source = new EventSource(`/api/tasks/${id}/stream`, { withCredentials: true });
  source.onopen = () => onConnection(true);
  source.onerror = () => onConnection(false);
  source.onmessage = (e: MessageEvent<string>) => {
    try {
      const parsed = TaskView.safeParse(JSON.parse(e.data));
      if (parsed.success) onView(parsed.data);
    } catch {
      // ignore a malformed frame
    }
  };
  return () => source.close();
}

/** Live list of model downloads (newest first). */
export function subscribeDownloads(onList: (downloads: Download[]) => void): () => void {
  const source = new EventSource("/api/downloads/stream", { withCredentials: true });
  source.onmessage = (e: MessageEvent<string>) => {
    try {
      const parsed = z.array(Download).safeParse(JSON.parse(e.data));
      if (parsed.success) onList(parsed.data);
    } catch {
      // ignore a malformed frame
    }
  };
  return () => source.close();
}
