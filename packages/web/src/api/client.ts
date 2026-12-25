import { z } from "zod";
import { errorMessageOf } from "../lib/api-error.ts";
import {
  ChatHit,
  OutcomesReply,
  ReviewReply,
  SuggestEditsEvent,
  type SuggestEditsBody,
  LessonsReply,
  TriageReply,
  Skill,
  SkillPreview,
  SkillsReply,
  QuizEvent,
  QuizItemsReply,
  QuizOverview,
  type ImportSkillBody,
  type MakeQuizBody,
  type QuizMark,
  type SkillFolder,
  type WriteSkillBody,
  type AddEditLessonBody,
  ResearchGathered,
  ResearchGaps,
  type ResearchGapsBody,
  ResearchPlan,
  ResearchReportEvent,
  type ResearchGatherBody,
  type ResearchPlanBody,
  type ResearchReportBody,
  Schedule,
  CreateScheduleBody,
  type UpdateScheduleBody,
  BenchCaseInfo,
  BenchStreamEvent,
  CatalogEntry,
  ChatStreamEvent,
  Conversation,
  ConversationDocument,
  Download,
  NextPairReply,
  PreferenceReveal,
  WritingCase,
  WritingStreamEvent,
  CompareStreamEvent,
  type CompareWritingBody,
  WritingSummary,
  type RunWritingBody,
  type WritingCaseBody,
  type PreferenceBody,
  DocumentOcrEvent,
  ExtractedDocument,
  GmailConnectStarted,
  GmailStatus,
  ContainerStatus,
  type ContainerEnvironment,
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
  type ConnectGmailBody,
  type ClaimVerdictBody,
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
import { whileVisible } from "../lib/while-visible.ts";

const DEFAULT_TIMEOUT_MS = 15_000;
/** Chats and tasks read at a time. */
export const CHATS_PAGE = 100;
export const TASKS_PAGE = 50;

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
  if (env.success) return new ApiError(env.data.code, errorMessageOf(env.data), res.status);
  return new ApiError("internal", `The server answered with an unexpected error (${res.status}).`, res.status);
}

async function request<S extends z.ZodType>(
  path: string,
  schema: S,
  init: { method?: string; body?: unknown; raw?: { body: Blob; type: string }; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<z.output<S>> {
  const signal = AbortSignal.any([init.signal ?? new AbortController().signal, AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS)]);
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      signal,
      ...(init.raw
        ? { headers: { "content-type": init.raw.type }, body: init.raw.body }
        : init.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) }
          : {}),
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
const WebStatus = z.object({
  braveConfigured: z.boolean(),
  openalexConfigured: z.boolean(),
  sources: z.array(z.object({ id: z.string(), label: z.string(), available: z.boolean() })),
});
export type WebStatus = z.infer<typeof WebStatus>;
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
  conversations: (before?: string) =>
    request(`/api/conversations?limit=${CHATS_PAGE}${before ? `&before=${encodeURIComponent(before)}` : ""}`, z.object({ conversations: z.array(Conversation), nextBefore: z.string().nullable() })),
  createConversation: () => request("/api/conversations", z.object({ conversation: Conversation }), { method: "POST", body: {} }),
  deleteConversation: (id: ConversationId) => request(`/api/conversations/${id}`, Empty, { method: "DELETE" }),
  workspaces: () => request("/api/workspaces", z.object({ workspaces: z.array(Workspace) })),
  addWorkspace: (path: string, readOnly: boolean, sensitive = false) =>
    request("/api/workspaces", z.object({ workspace: Workspace }), { method: "POST", body: { path, readOnly, sensitive } }),
  setWorkspaceContainer: (id: string, container: ContainerEnvironment | null) =>
    request(`/api/workspaces/${id}`, z.object({ workspace: Workspace }), { method: "PATCH", body: { container } }),
  containers: () => request("/api/containers", ContainerStatus),
  downloadContainerImage: (env: ContainerEnvironment) => request(`/api/containers/images/${env}`, ContainerStatus, { method: "POST" }),
  removeWorkspace: (id: string) => request(`/api/workspaces/${id}`, Empty, { method: "DELETE" }),
  indexWorkspace: (id: string) =>
    request(
      `/api/workspaces/${id}/index`,
      z.object({ workspace: Workspace, filesIndexed: z.number(), chunksIndexed: z.number(), embedded: z.boolean(), scannedPagesUnread: z.number(), moreFiles: z.boolean() }),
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
  /** Reads a PDF's text on the server (pdf.js in a sandboxed worker), with a [page N] marker per page. */
  extractDocument: (file: Blob) =>
    request("/api/documents/extract", ExtractedDocument, { method: "POST", raw: { body: file, type: "application/pdf" }, timeoutMs: 120_000 }),
  writingCases: () => request("/api/writing/cases", z.object({ cases: z.array(WritingCase) })),
  createWritingCase: (body: WritingCaseBody) => request("/api/writing/cases", z.object({ case: WritingCase }), { method: "POST", body }),
  updateWritingCase: (id: string, body: WritingCaseBody) => request(`/api/writing/cases/${id}`, z.object({ case: WritingCase }), { method: "PUT", body }),
  deleteWritingCase: (id: string) => request(`/api/writing/cases/${id}`, Empty, { method: "DELETE" }),
  writingPair: () => request("/api/writing/pair", NextPairReply),
  writingPreference: (body: PreferenceBody) => request("/api/writing/preferences", PreferenceReveal, { method: "POST", body }),
  writingSummary: () => request("/api/writing/summary", WritingSummary),
  webStatus: () => request("/api/web", WebStatus),
  setSearchKey: (service: "brave" | "openalex", key: string) => request(`/api/web/${service}-key`, WebStatus, { method: "PUT", body: { key } }),
  clearSearchKey: (service: "brave" | "openalex") => request(`/api/web/${service}-key`, Empty, { method: "DELETE" }),
  gmailStatus: () => request("/api/gmail", GmailStatus),
  /** Starts the Google sign-in; open the returned URL in the browser. */
  connectGmail: (body: ConnectGmailBody) => request("/api/gmail/connect", GmailConnectStarted, { method: "POST", body }),
  /** Signs in with the saved key: another account, or `account` again after Google ended its sign-in. */
  reconnectGmail: (account?: string) => request("/api/gmail/reconnect", GmailConnectStarted, { method: "POST", body: account ? { account } : {} }),
  /** Stops waiting for a browser sign-in; connected accounts stay. */
  cancelGmailSignIn: () => request("/api/gmail/sign-in", Empty, { method: "DELETE" }),
  removeGmailAccount: (email: string) => request(`/api/gmail/accounts/${encodeURIComponent(email)}`, Empty, { method: "DELETE" }),
  tasks: (before?: string) =>
    request(`/api/tasks?limit=${TASKS_PAGE}${before ? `&before=${encodeURIComponent(before)}` : ""}`, z.object({ tasks: z.array(TaskSummary), nextBefore: z.string().nullable() })),
  /** What scheduled runs set aside for the user (ADR-0030). */
  review: () => request("/api/review", ReviewReply),
  markTaskOpened: (id: string) => request(`/api/tasks/${id}/opened`, Empty, { method: "POST" }),
  outcomes: () => request("/api/outcomes", OutcomesReply),
  searchChats: (q: string, signal: AbortSignal) => request(`/api/conversations/search?q=${encodeURIComponent(q)}`, z.object({ hits: z.array(ChatHit) }), { signal }),
  schedules: () => request("/api/schedules", z.object({ schedules: z.array(Schedule) })),
  createSchedule: (body: z.input<typeof CreateScheduleBody>) => request("/api/schedules", z.object({ schedule: Schedule }), { method: "POST", body }),
  updateSchedule: (id: string, body: UpdateScheduleBody) => request(`/api/schedules/${id}`, z.object({ schedule: Schedule }), { method: "PATCH", body }),
  deleteSchedule: (id: string) => request(`/api/schedules/${id}`, Empty, { method: "DELETE" }),
  researchPlan: (body: ResearchPlanBody, signal?: AbortSignal) => request("/api/research/plan", ResearchPlan, { method: "POST", body, timeoutMs: 180_000, ...(signal ? { signal } : {}) }),
  /** Sends the approved searches; the server waits for every source, so allow time. */
  researchGaps: (body: ResearchGapsBody, signal?: AbortSignal) => request("/api/research/gaps", ResearchGaps, { method: "POST", body, timeoutMs: 180_000, ...(signal ? { signal } : {}) }),
  researchGather: (body: ResearchGatherBody, signal?: AbortSignal) => request("/api/research/gather", ResearchGathered, { method: "POST", body, timeoutMs: 180_000, ...(signal ? { signal } : {}) }),
  saveReport: (body: { workspaceId: string; title: string; markdown: string }) =>
    request("/api/research/save", z.object({ path: z.string(), folder: z.string() }), { method: "POST", body }),
  runScheduleNow: (id: string) => request(`/api/schedules/${id}/run`, z.object({ task: Task }), { method: "POST" }),
  createTask: (body: { goal: string; workspaceId: string; provider: string; model: string; roles?: ModelRoles; webResearch?: boolean }) =>
    request("/api/tasks", z.object({ task: Task }), { method: "POST", body }),
  /** Pins a finished run's plan as a golden test case. */
  pinTaskAsCase: (taskId: string) => request(`/api/golden/pin-task/${taskId}`, z.object({ case: GoldenCase }), { method: "POST" }),
  editPlan: (id: string, plan: Plan) => request(`/api/tasks/${id}/plan`, TaskView, { method: "PUT", body: { plan } }),
  /** searchesWithoutAsking: the plan's web searches run without asking each time (page reads still ask). */
  approvePlan: (id: string, opts?: { searchesWithoutAsking: boolean }) =>
    request(`/api/tasks/${id}/approve`, Empty, { method: "POST", ...(opts ? { body: opts } : {}) }),
  /** Makes (or reuses) the one-click "Clockwork notes" folder for email and research tasks. */
  createNotesFolder: () => request("/api/workspaces/notes-folder", z.object({ workspace: Workspace }), { method: "POST" }),
  cancelTask: (id: string) => request(`/api/tasks/${id}/cancel`, Empty, { method: "POST" }),
  replanTask: (id: string) => request(`/api/tasks/${id}/replan`, z.object({ task: Task }), { method: "POST" }),
  revertTask: (id: string) =>
    request(`/api/tasks/${id}/revert`, z.object({ revertedFiles: z.array(z.string()), view: TaskView }), { method: "POST" }),
  /** A proposal set aside is carried out before the answer comes, which can take several calls to Gmail. */
  decide: (toolCallId: string, decision: DecideToolCallBody) =>
    request(`/api/tool-calls/${toolCallId}/decision`, Empty, { method: "POST", body: decision, timeoutMs: 65_000 }),
  startEngine: (id: string) => request(`/api/engines/${id}/start`, z.object({ engines: z.array(ProviderStatus) }), { method: "POST", timeoutMs: 40_000 }),
  startDownload: (provider: string, model: string) => request("/api/downloads", z.object({ download: Download }), { method: "POST", body: { provider, model } }),
  cancelDownload: (id: string) => request(`/api/downloads/${id}/cancel`, Empty, { method: "POST" }),
  messages: (id: ConversationId, signal?: AbortSignal) =>
    request(`/api/conversations/${id}/messages`, z.object({ conversation: Conversation, messages: z.array(StoredMessage), document: ConversationDocument.nullable() }), signal ? { signal } : {}),
  removeDocument: (id: ConversationId) => request(`/api/conversations/${id}/document`, Empty, { method: "DELETE" }),
  claimVerdict: (body: ClaimVerdictBody) => request("/api/claim-verdicts", Empty, { method: "POST", body }),
  triage: () => request("/api/triage", TriageReply),
  removeTriage: (id: string) => request(`/api/triage/${id}`, Empty, { method: "DELETE" }),
  removeAllTriage: () => request("/api/triage", Empty, { method: "DELETE" }),
  skills: () => request("/api/skills", SkillsReply),
  previewSkill: (body: SkillFolder) => request("/api/skills/preview", SkillPreview, { method: "POST", body }),
  importSkill: (body: ImportSkillBody) => request("/api/skills/import", z.object({ skill: Skill }), { method: "POST", body }),
  writeSkill: (body: WriteSkillBody) => request("/api/skills", z.object({ skill: Skill }), { method: "POST", body }),
  updateSkill: (id: string, body: WriteSkillBody) => request(`/api/skills/${id}`, z.object({ skill: Skill }), { method: "PUT", body }),
  removeSkill: (id: string) => request(`/api/skills/${id}`, Empty, { method: "DELETE" }),
  quizzes: () => request("/api/quizzes", QuizOverview),
  /** The due questions of one quiz, or today's share of all of them. */
  quizQuestions: (deckId?: string) => request(`/api/quizzes/due${deckId ? `?deck=${deckId}` : ""}`, QuizItemsReply),
  markQuestion: (id: string, mark: QuizMark) => request(`/api/quizzes/items/${id}/review`, Empty, { method: "POST", body: { mark } }),
  removeQuestion: (id: string) => request(`/api/quizzes/items/${id}`, Empty, { method: "DELETE" }),
  removeQuiz: (id: string) => request(`/api/quizzes/${id}`, Empty, { method: "DELETE" }),
  lessons: () => request("/api/lessons", LessonsReply),
  addEditLesson: (body: AddEditLessonBody) => request("/api/lessons", Empty, { method: "POST", body }),
  removeLesson: (id: string) => request(`/api/lessons/${id}`, Empty, { method: "DELETE" }),
  removeAllLessons: () => request("/api/lessons", Empty, { method: "DELETE" }),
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

/**
 * Reads a PDF's scanned pages with the local vision model, reporting progress per page. Resolves with the finished
 * document (text of every page, scans included), or throws; returns null when cancelled.
 */
export async function ocrDocument(file: Blob, onProgress: (done: number, total: number, model: string) => void, signal: AbortSignal, kind: "page" | "table" = "page"): Promise<ExtractedDocument | null> {
  let res: Response;
  try {
    res = await fetch(`/api/documents/ocr${kind === "table" ? "?tables=1" : ""}`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/pdf" }, body: file, signal });
  } catch {
    if (signal.aborted) return null;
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
        const parsed = DocumentOcrEvent.safeParse(raw);
        if (!parsed.success) continue;
        const ev = parsed.data;
        if (ev.type === "progress") onProgress(ev.done, ev.total, ev.model);
        else if (ev.type === "done") return ev.document;
        else throw new ApiError("engine_error", ev.message, 200);
      }
    }
  } catch (err) {
    if (signal.aborted) return null;
    if (err instanceof ApiError) throw err;
    throw new ApiError("offline", "The connection to the server dropped while the scanned pages were being read.", 0);
  }
  if (signal.aborted) return null;
  throw new ApiError("internal", "The server stopped before the scanned pages were read.", 0);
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

/** Streams suggested edits for a text, part by part. */
export function streamSuggestedEdits(body: SuggestEditsBody, onEvent: (event: SuggestEditsEvent) => void, signal: AbortSignal): Promise<void> {
  return postSse("/api/edits/suggest", body, SuggestEditsEvent, onEvent, signal, "The connection to the server dropped while suggesting edits.");
}

/** Makes a quiz from a document, question by question. */
export function streamQuiz(body: MakeQuizBody, onEvent: (event: QuizEvent) => void, signal: AbortSignal): Promise<void> {
  return postSse("/api/quizzes", body, QuizEvent, onEvent, signal, "The connection to the server dropped while making the quiz.");
}

/** Writes a research report from the approved sources, streaming it as it's written. */
export function streamResearchReport(body: ResearchReportBody, onEvent: (event: ResearchReportEvent) => void, signal: AbortSignal): Promise<void> {
  return postSse("/api/research/report", body, ResearchReportEvent, onEvent, signal, "The connection to the server dropped while writing the report.");
}

/** Runs the golden set (or some of its cases) on one model, case by case. */
export function streamGoldenRun(
  body: { provider: string; model: string; caseIds?: string[] },
  onEvent: (event: GoldenStreamEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  return postSse("/api/golden/run", body, GoldenStreamEvent, onEvent, signal, "The connection to the server dropped during the run.");
}

/** Compares two versions of the app on the writing cases, through its own chat. */
export function streamWritingCompare(body: CompareWritingBody, onEvent: (event: CompareStreamEvent) => void, signal: AbortSignal): Promise<void> {
  return postSse("/api/writing/compare", body, CompareStreamEvent, onEvent, signal, "The connection to the server dropped during the comparison.");
}

/** Runs a model on the writing cases; each answer arrives judged against its checklist. */
export function streamWritingRun(body: RunWritingBody, onEvent: (event: WritingStreamEvent) => void, signal: AbortSignal): Promise<void> {
  return postSse("/api/writing/runs", body, WritingStreamEvent, onEvent, signal, "The connection to the server dropped during the run.");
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
  return whileVisible(() => {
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
  });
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
