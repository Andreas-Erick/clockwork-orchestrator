import type {
  Conversation,
  EngineStatus,
  StoredMessage,
  Subtask,
  SubtaskState,
  TaskSummary,
  TaskView,
  ToolCallRecord,
  Workspace,
} from "@co/core";
import type { Draft } from "../state/useThread.ts";
import { CORE_POS, HALL_STATIONS, HALL_WORKBENCHES, STATUS_BOARD } from "./hall-layout.ts";
import { gearTrainBoardLine, type GearTrainCounts } from "./hall-motion.ts";

export type AtelierLayoutMode = "desk" | "split" | "atelier";

export type StationId =
  | "escapement-core"
  | "drafting-table"
  | "dialogue-desk"
  | "pal-forge"
  | "rag-archive"
  | "workbench-1"
  | "workbench-2"
  | "workbench-3"
  | "workbench-4";

export type AgentPosture =
  | "idle"
  | "walking"
  | "thinking"
  | "typing"
  | "reading"
  | "computing"
  | "awaiting_approval"
  | "celebrating"
  | "alert";

export type BeaconKind = "none" | "active" | "thinking" | "approval" | "plan" | "ok" | "error";

export interface Vec3Tuple {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface StationDescriptor {
  readonly id: StationId;
  readonly label: string;
  readonly roleTitle: string;
  readonly position: Vec3Tuple;
  /** Facing angle in radians around Y axis for the desk/agent. */
  readonly rotationY: number;
  readonly beacon: BeaconKind;
  readonly headline: string;
  readonly screenLines: readonly string[];
  readonly badge: string | null;
  readonly subtaskOrdinal: number | null;
  readonly pendingCall: ToolCallRecord | null;
}

export interface AgentDescriptor {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly accentHue: "teal" | "brass" | "violet" | "emerald" | "coral";
  readonly homeStation: StationId;
  readonly targetStation: StationId;
  readonly posture: AgentPosture;
  readonly speechBubble: string | null;
  readonly pendingApproval: boolean;
}

export interface EscapementTelemetry {
  readonly rpm: number;
  readonly swapping: boolean;
  readonly swapLabel: string | null;
  readonly busy: boolean;
  readonly offline: boolean;
  readonly vramUsedRatio: number;
  readonly weightsRatio: number;
  readonly kvRatio: number;
  readonly computeRatio: number;
  readonly displayRatio: number;
  readonly temperatureC: number | null;
  readonly powerWatts: number | null;
  readonly spillover: boolean;
  readonly modelLabel: string;
}

/** Gear Train state of the active run: what the split-flap board and the dais walk-ups show. */
export interface GearTrainState extends GearTrainCounts {
  /** Ready-made board line (fits the board), or null when there is nothing parallel or escalated to report. */
  readonly boardLine: string | null;
  readonly escalationModel: string | null;
}

export interface AtelierSceneModel {
  readonly gearTrain: GearTrainState;
  readonly escapement: EscapementTelemetry;
  readonly stations: readonly StationDescriptor[];
  readonly agents: readonly AgentDescriptor[];
  readonly activeWorkspaceName: string | null;
  readonly indexedChunks: number;
  readonly pendingApprovalStationId: StationId | null;
  readonly recommendedFocusStationId: StationId;
}

export interface DeriveAtelierInput {
  readonly status: EngineStatus | null;
  readonly connected: boolean;
  readonly selectedModel: string | null;
  readonly draft: Draft | null;
  readonly messages: readonly StoredMessage[];
  readonly conversation: Conversation | null;
  readonly activeTask: TaskView | null;
  readonly recentRuns: readonly TaskSummary[];
  readonly activeWorkspace: Workspace | null;
}

const WORKBENCH_IDS: readonly [StationId, StationId, StationId, StationId] = [
  "workbench-1",
  "workbench-2",
  "workbench-3",
  "workbench-4",
];

// Long Workshop Hall placement lives in hall-layout.ts (shared with the renderer and its tests).
const WORKBENCH_COORDS: readonly { pos: Vec3Tuple; rotY: number }[] = HALL_WORKBENCHES;

function trimLine(text: string, max = 44): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

function tailLines(text: string, lineCount = 3, width = 42): string[] {
  const raw = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (raw.length === 0) return [];
  return raw.slice(-lineCount).map((l) => trimLine(l, width));
}

function mapSubtaskBeacon(state: SubtaskState): BeaconKind {
  switch (state) {
    case "blocked_on_approval":
      return "approval";
    case "running":
      return "active";
    case "deferred":
      return "thinking";
    case "succeeded":
      return "ok";
    case "failed":
    case "timed_out":
      return "error";
    case "queued":
    case "cancelled":
      return "none";
  }
}

function mapSubtaskPosture(state: SubtaskState): AgentPosture {
  switch (state) {
    case "blocked_on_approval":
      return "awaiting_approval";
    case "running":
      return "typing";
    case "succeeded":
      return "celebrating";
    case "failed":
    case "timed_out":
      return "alert";
    case "deferred":
    case "queued":
    case "cancelled":
      return "idle";
  }
}

const IN_PROGRESS: ReadonlySet<SubtaskState> = new Set(["running", "blocked_on_approval"]);

/**
 * Gear Train: a step handed to the escalation model (or queued behind one that was) is worked at the dais,
 * the large model's station, so its agent walks there; it returns to its bench once the step is finished.
 */
export function headsToDais(step: Pick<Subtask, "state" | "escalated">): boolean {
  return step.state === "deferred" || (step.escalated && IN_PROGRESS.has(step.state));
}

/** Counts for the board: worker steps running side by side, steps waiting for the gear swap, steps on the large model. */
export function gearTrainCounts(subtasks: readonly Pick<Subtask, "state" | "escalated">[]): GearTrainCounts {
  let benchesRunning = 0;
  let waiting = 0;
  let onLargeModel = 0;
  for (const s of subtasks) {
    if (s.state === "deferred") waiting++;
    else if (IN_PROGRESS.has(s.state)) {
      if (s.escalated) onLargeModel++;
      else benchesRunning++;
    }
  }
  return { benchesRunning, waiting, onLargeModel };
}

/** The step a bench shows: one in progress or handed over first, else the latest one assigned to it. */
function benchStep(subtasks: readonly Subtask[], slotIdx: number): Subtask | null {
  const matching = subtasks.filter((_, idx) => idx % 4 === slotIdx);
  return (
    matching.find((s) => IN_PROGRESS.has(s.state)) ??
    matching.find((s) => s.state === "deferred") ??
    matching[matching.length - 1] ??
    null
  );
}

/**
 * Pure deterministic projection of Clockwork Orchestrator's live engine, thread, RAG, PAL,
 * and delegation state into the 3D Atelier & Ops Floor model. Consumes zero LLM tokens.
 */
export function deriveAtelierScene(input: DeriveAtelierInput): AtelierSceneModel {
  const { status, connected, selectedModel, draft, messages, conversation, activeTask, recentRuns, activeWorkspace } = input;

  // 1. Escapement Core Physics
  const gpu = status?.gpu ?? null;
  const totalMb = gpu && gpu.totalMb > 0 ? gpu.totalMb : 24_576;
  const vramUsedRatio = gpu ? Math.min(1, Math.max(0, gpu.usedMb / totalMb)) : 0;
  const b = status?.vramBreakdown ?? null;
  const weightsRatio = b ? Math.min(1, b.weightsMb / totalMb) : vramUsedRatio * 0.72;
  const kvRatio = b ? Math.min(1, b.kvCacheMb / totalMb) : vramUsedRatio * 0.16;
  const computeRatio = b ? Math.min(1, b.computeMb / totalMb) : vramUsedRatio * 0.06;
  const displayRatio = b ? Math.min(1, b.displayOsMb / totalMb) : 0.05;
  const swap = status?.swap ?? null;
  const busy = Boolean(status?.activeRequest) || draft !== null;
  const offline = !connected || (status !== null && status.resident.length === 0 && selectedModel === null);

  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant") ?? null;
  const liveTokPerSec =
    draft?.usage?.tokensPerSecond ??
    (busy ? 36 : lastAssistant?.usage?.tokensPerSecond ? Math.min(8, lastAssistant.usage.tokensPerSecond * 0.05) : 0);

  const rpm = !connected
    ? 0
    : swap
      ? 22
      : busy
        ? Math.max(14, Math.min(90, liveTokPerSec * 1.15))
        : status && status.resident.length > 0
          ? 2.5
          : 0.6;

  const escapement: EscapementTelemetry = {
    rpm,
    swapping: swap !== null,
    swapLabel: swap ? `Loading ${swap.to}` : null,
    busy,
    offline,
    vramUsedRatio,
    weightsRatio,
    kvRatio,
    computeRatio,
    displayRatio,
    temperatureC: gpu?.temperatureC ?? null,
    powerWatts: gpu?.powerWatts ?? null,
    spillover: status?.coTenancy?.spilloverDetected ?? false,
    modelLabel: swap ? `→ ${swap.to}` : (selectedModel ?? status?.resident[0]?.model ?? "No model selected"),
  };

  // 2. Escapement Core Station card
  const coreStation: StationDescriptor = {
    id: "escapement-core",
    label: "GPU Escapement Core",
    roleTitle: gpu?.name ?? "Local Accelerator",
    position: { x: CORE_POS.x, y: 0, z: CORE_POS.z },
    rotationY: 0,
    beacon: escapement.spillover ? "error" : swap ? "thinking" : busy ? "active" : "none",
    headline: swap ? `Swapping → ${swap.to}` : escapement.modelLabel,
    screenLines: [
      gpu ? `VRAM ${(gpu.usedMb / 1024).toFixed(1)} / ${(gpu.totalMb / 1024).toFixed(1)} GB` : "VRAM telemetry standby",
      b ? `Model ${(b.weightsMb / 1024).toFixed(1)} GB · conversation memory ${(b.kvCacheMb / 1024).toFixed(2)} GB` : "One request at a time",
      gpu?.temperatureC !== undefined
        ? `${Math.round(gpu.temperatureC)}°C · ${gpu.powerWatts !== undefined ? `${Math.round(gpu.powerWatts)}W` : "local"}`
        : "100% air-gapped local engine",
    ],
    badge: escapement.spillover ? "PCIe Spillover" : busy ? `${Math.round(rpm)} RPM` : "Resident",
    subtaskOrdinal: null,
    pendingCall: null,
  };

  // 3. Drafting Table (Planner & Repo Scout)
  const task = activeTask?.task ?? null;
  const planning = task?.state === "draft" || task?.state === "planning";
  const planReview = task?.state === "awaiting_plan_approval";
  const planSteps = task?.plan?.subtasks ?? [];
  const latestRunSummary = recentRuns[0] ?? null;

  const draftingStation: StationDescriptor = {
    id: "drafting-table",
    label: "Drafting Table",
    roleTitle: "Repo Scout & Task Planner",
    position: HALL_STATIONS["drafting-table"].pos,
    rotationY: HALL_STATIONS["drafting-table"].rotY,
    beacon: planReview ? "plan" : planning ? "thinking" : task ? "active" : "none",
    headline: task
      ? trimLine(task.goal, 48)
      : latestRunSummary
        ? `Last run: ${trimLine(latestRunSummary.goal, 36)}`
        : "Ready to scout repo & plan subtasks",
    screenLines: planReview
      ? [
          `⚑ Plan ready: ${planSteps.length} single-step subtasks`,
          ...planSteps.slice(0, 2).map((s, idx) => `${idx + 1}. ${trimLine(s.goal, 36)}`),
        ]
      : planning
        ? ["Zero-token Repo Scout complete", "Synthesizing two-pass step plan…"]
        : task
          ? [
              `State: ${task.state.replaceAll("_", " ")}`,
              (activeTask?.instinctsApplied?.length ?? 0) > 0
                ? `Using ${activeTask?.instinctsApplied?.length ?? 0} saved rules`
                : `${activeTask?.subtasks.length ?? 0} steps scheduled`,
            ]
          : ["Delegate a goal to wake the Planner"],
    badge: planReview ? "Approve Plan" : planning ? "Planning…" : task ? `${activeTask?.subtasks.length ?? 0} steps` : null,
    subtaskOrdinal: null,
    pendingCall: null,
  };

  // 4. Dialogue Desk (Cognitive Chat & Synthesis)
  const isThinkingNow = Boolean(draft && draft.thinking.length > 0 && draft.content.length === 0);
  const isStreamingText = Boolean(draft && draft.content.length > 0);
  const lastReceipt = lastAssistant?.receipt ?? null;

  const dialogueLines: string[] = draft
    ? isStreamingText
      ? tailLines(draft.content, 3, 40)
      : isThinkingNow
        ? ["<think>", ...tailLines(draft.thinking, 2, 38)]
        : [`Phase: ${draft.phase}`, draft.queuePosition > 0 ? `Queue slot #${draft.queuePosition}` : "Prefilling prompt…"]
    : lastAssistant
      ? [
          ...tailLines(lastAssistant.content, 2, 40),
          lastReceipt
            ? `Tier: ${lastReceipt.effortResolved}${lastReceipt.oscillationStopped ? " · osc-guard ✓" : ""}`
            : "Idle · ready for prompt",
        ]
      : ["Adaptive effort: Auto / Instant / Balanced / Deep", "Zero-cloud local dialogue console"];

  const dialogueStation: StationDescriptor = {
    id: "dialogue-desk",
    label: "Synthesis Console",
    roleTitle: "Cognitive Router & Dialogue",
    position: HALL_STATIONS["dialogue-desk"].pos,
    rotationY: HALL_STATIONS["dialogue-desk"].rotY,
    beacon: isThinkingNow ? "thinking" : draft ? "active" : lastAssistant ? "ok" : "none",
    headline: conversation ? trimLine(conversation.title, 44) : "Live Compound Chat",
    screenLines: dialogueLines,
    badge: isThinkingNow
      ? "Thinking"
      : isStreamingText
        ? "Streaming"
        : lastReceipt
          ? `${lastReceipt.effortResolved.toUpperCase()}`
          : null,
    subtaskOrdinal: null,
    pendingCall: null,
  };

  // 5. PAL Forge & Extrinsic Verifier
  const livePalCalls = draft?.palCalls ?? lastReceipt?.palCalls ?? [];
  const palActiveNow = Boolean(draft && draft.palCalls.length > 0);
  const verifyingTask = task?.state === "verifying";
  const cv = lastReceipt?.codeVerification;
  const verifyNote =
    draft?.verificationNote ??
    (cv && cv.checkedBlocks > 0 ? `Verified ${cv.checkedBlocks} block${cv.checkedBlocks === 1 ? "" : "s"} (${cv.repaired ? "repaired" : "clean"})` : null);

  const palStation: StationDescriptor = {
    id: "pal-forge",
    label: "PAL & Verifier Forge",
    roleTitle: "Air-Gapped JS / SQLite & Checks",
    position: HALL_STATIONS["pal-forge"].pos,
    rotationY: HALL_STATIONS["pal-forge"].rotY,
    beacon: verifyingTask || palActiveNow ? "active" : livePalCalls.length > 0 || verifyNote ? "ok" : "none",
    headline: verifyingTask
      ? "Running deterministic acceptance check…"
      : livePalCalls.length > 0
        ? `${livePalCalls[livePalCalls.length - 1]!.tool}: ${trimLine(livePalCalls[livePalCalls.length - 1]!.output, 32)}`
        : verifyNote
          ? `Code check: ${trimLine(verifyNote, 34)}`
          : "Node Worker + :memory: SQLite standby",
    screenLines:
      livePalCalls.length > 0
        ? livePalCalls.slice(-2).flatMap((c) => [`> ${c.tool}: ${trimLine(c.code, 34)}`, `= ${trimLine(c.output, 36)}`])
        : verifyingTask
          ? ["Executing zero-shell acceptance gate", "Verifying exit code & file invariants"]
          : ["compute_js (64 MB worker sandbox)", "compute_sql (ephemeral SQLite)", "Extrinsic AST/JSON/SQL self-repair"],
    badge: verifyingTask ? "Verifying" : livePalCalls.length > 0 ? `PAL ×${livePalCalls.length}` : verifyNote ? "Verified ✓" : null,
    subtaskOrdinal: null,
    pendingCall: null,
  };

  // 6. Hybrid RAG Archive & Episodic Vault
  const liveCitations = draft?.ragCitations ?? lastReceipt?.rag?.citations ?? [];
  const ragActiveNow = Boolean(draft && draft.ragCitations.length > 0);
  const indexedChunks = activeWorkspace?.indexedChunks ?? 0;
  const ledgerFacts = conversation?.ledger?.verifiedFacts ?? [];

  const ragStation: StationDescriptor = {
    id: "rag-archive",
    label: "Hybrid RAG Archive",
    roleTitle: "FTS5 BM25 + Vector RRF + Ledger",
    position: HALL_STATIONS["rag-archive"].pos,
    rotationY: HALL_STATIONS["rag-archive"].rotY,
    beacon: ragActiveNow ? "active" : liveCitations.length > 0 || indexedChunks > 0 ? "ok" : "none",
    headline: activeWorkspace ? `Workspace: ${activeWorkspace.name}` : "Knowledge Vault & Episodic Ledger",
    screenLines:
      liveCitations.length > 0
        ? [
            `Grounded (${draft?.ragMode ?? lastReceipt?.rag?.mode ?? "fts5"} · RRF k=10):`,
            ...liveCitations.slice(0, 2).map((c) =>
              c.startLine ? `[${trimLine(c.source, 26)}:L${c.startLine}-${c.endLine ?? c.startLine}]` : `[${trimLine(c.source, 30)}]`,
            ),
          ]
        : [
            indexedChunks > 0 ? `${indexedChunks} contextual chunks indexed` : "Index a workspace to enable CRAG",
            ledgerFacts.length > 0 ? `Remembering ${ledgerFacts.length} key facts from earlier` : "Keeping the chat within what it can reliably remember",
          ],
    badge: liveCitations.length > 0 ? `${liveCitations.length} citations` : indexedChunks > 0 ? `${indexedChunks} chunks` : null,
    subtaskOrdinal: null,
    pendingCall: null,
  };

  // 7. Four Surgical Workbenches
  const subtasks = activeTask?.subtasks ?? [];
  const escalationModel = task?.roles?.escalation?.model ?? null;
  const toolCalls = activeTask?.toolCalls ?? [];

  // Map each workbench slot (0..3) to the most relevant subtask for that slot
  const workbenchStations: StationDescriptor[] = WORKBENCH_IDS.map((stationId, slotIdx) => {
    const coord = WORKBENCH_COORDS[slotIdx]!;
    // If >4 subtasks exist, prefer showing an active/blocked/handed-over subtask mapped to this slot, or latest wave
    const activeMatch = benchStep(subtasks, slotIdx);

    if (!activeMatch) {
      return {
        id: stationId,
        label: `Workbench ${slotIdx + 1}`,
        roleTitle: `Surgical Worker #${slotIdx + 1}`,
        position: coord.pos,
        rotationY: coord.rotY,
        beacon: "none",
        headline: "Standby for subtask assignment",
        screenLines: ["Tools: fs_search · fs_read · fs_edit · shell", "20K token budget · max 8 tool turns"],
        badge: null,
        subtaskOrdinal: null,
        pendingCall: null,
      };
    }

    const stepCalls = toolCalls.filter((c) => c.subtaskId === activeMatch.id);
    const pendingCall = stepCalls.find((c) => c.status === "pending_approval") ?? null;
    const latestCall = pendingCall ?? stepCalls[stepCalls.length - 1] ?? null;

    const callSummaryLines: string[] = [];
    const atDais = headsToDais(activeMatch);
    if (atDais) {
      callSummaryLines.push(
        activeMatch.state === "deferred" ? `Waiting for ${escalationModel ?? "the bigger model"}` : `On ${activeMatch.model ?? escalationModel ?? "the bigger model"}`,
      );
      if (activeMatch.escalationReason) callSummaryLines.push(trimLine(activeMatch.escalationReason, 38));
    }
    if (pendingCall) {
      if (pendingCall.preview.kind === "write") {
        callSummaryLines.push(`⚑ ${pendingCall.name}: ${trimLine(pendingCall.preview.path, 28)}`);
        callSummaryLines.push(`Diff: +${pendingCall.preview.added} / -${pendingCall.preview.removed} lines`);
      } else if (pendingCall.preview.kind === "command") {
        callSummaryLines.push(`⚑ shell: ${trimLine(pendingCall.preview.argv.join(" "), 32)}`);
      } else if (pendingCall.preview.kind === "mcp") {
        callSummaryLines.push(`⚑ MCP ${pendingCall.preview.server}.${pendingCall.preview.tool}`);
      } else if (pendingCall.preview.kind === "email_draft") {
        callSummaryLines.push(`⚑ Draft to ${trimLine(pendingCall.preview.to.join(", "), 28)}`);
        callSummaryLines.push(trimLine(pendingCall.preview.subject, 38));
      } else if (pendingCall.preview.kind === "web") {
        callSummaryLines.push(pendingCall.preview.action === "search" ? `⚑ Web search: ${trimLine(pendingCall.preview.query ?? "", 26)}` : `⚑ Read: ${trimLine(pendingCall.preview.url ?? "", 30)}`);
      } else if (pendingCall.preview.kind === "email_read") {
        callSummaryLines.push(pendingCall.preview.query !== null ? `⚑ Search mail: ${trimLine(pendingCall.preview.query, 26)}` : "⚑ Read an email");
      } else if (pendingCall.preview.kind === "email_labels") {
        const n = pendingCall.preview.messages.length;
        callSummaryLines.push(`⚑ Label ${n} email${n === 1 ? "" : "s"}`);
      }
    } else if (latestCall) {
      callSummaryLines.push(`Tool: ${latestCall.name} (${latestCall.status})`);
      if (latestCall.output) {
        const snippet = tailLines(latestCall.output, 1, 36)[0];
        if (snippet) callSummaryLines.push(snippet);
      }
    } else if (atDais) {
      // the hand-over lines above already say what is happening
    } else if (activeMatch.summary) {
      callSummaryLines.push(trimLine(activeMatch.summary, 38));
    } else {
      callSummaryLines.push(`Step ${activeMatch.index + 1}: ${activeMatch.state.replaceAll("_", " ")}`);
    }

    return {
      id: stationId,
      label: `Workbench ${slotIdx + 1}`,
      roleTitle: `Step ${activeMatch.index + 1} Worker`,
      position: coord.pos,
      rotationY: coord.rotY,
      beacon: mapSubtaskBeacon(activeMatch.state),
      headline: `Step ${activeMatch.index + 1}: ${trimLine(activeMatch.goal, 38)}`,
      screenLines: callSummaryLines,
      badge:
        activeMatch.state === "blocked_on_approval"
          ? "⚑ Approve (A/E/D)"
          : activeMatch.state === "deferred"
            ? "Gear swap"
            : atDais
              ? "Big model"
          : activeMatch.state === "running"
            ? latestCall
              ? latestCall.name
              : "Working…"
            : activeMatch.state === "succeeded"
              ? "Done ✓"
              : activeMatch.state === "failed"
                ? "Failed ✕"
                : `Step ${activeMatch.index + 1}`,
      subtaskOrdinal: activeMatch.index,
      pendingCall,
    };
  });

  const stations: readonly StationDescriptor[] = [
    coreStation,
    draftingStation,
    dialogueStation,
    palStation,
    ragStation,
    ...workbenchStations,
  ];

  // 8. Agents & Dynamic Station-to-Station Choreography
  const agents: AgentDescriptor[] = [
    {
      id: "agent-planner",
      name: "Architect",
      role: "Planner & Repo Scout",
      accentHue: "brass",
      homeStation: "drafting-table",
      targetStation: "drafting-table",
      posture: planReview ? "awaiting_approval" : planning ? "thinking" : task?.state === "done" ? "celebrating" : "idle",
      speechBubble: planReview
        ? `Plan ready (${planSteps.length} steps)`
        : planning
          ? "Scouting repo & drafting plan…"
          : null,
      pendingApproval: planReview,
    },
    {
      id: "agent-synthesist",
      name: "Synthesist",
      role: "Cognitive Chat Lead",
      accentHue: "teal",
      homeStation: "dialogue-desk",
      targetStation: ragActiveNow && !isStreamingText ? "rag-archive" : "dialogue-desk",
      posture: isThinkingNow
        ? "thinking"
        : isStreamingText
          ? "typing"
          : ragActiveNow
            ? "walking"
            : draft
              ? "reading"
              : "idle",
      speechBubble: isThinkingNow
        ? "Reasoning…"
        : isStreamingText
          ? "Synthesizing reply…"
          : ragActiveNow
            ? `Fetching ${liveCitations.length} citations…`
            : null,
      pendingApproval: false,
    },
    {
      id: "agent-verifier",
      name: "Verifier",
      role: "PAL Compute & Checks",
      accentHue: "emerald",
      homeStation: "pal-forge",
      targetStation: palActiveNow ? "dialogue-desk" : "pal-forge",
      posture: verifyingTask || palActiveNow ? "computing" : livePalCalls.length > 0 ? "celebrating" : "idle",
      speechBubble: verifyingTask
        ? "Running deterministic check…"
        : palActiveNow
          ? "Executing local PAL sandbox…"
          : null,
      pendingApproval: false,
    },
    {
      id: "agent-curator",
      name: "Curator",
      role: "Hybrid RAG & Ledger",
      accentHue: "violet",
      homeStation: "rag-archive",
      targetStation: "rag-archive",
      posture: ragActiveNow ? "reading" : "idle",
      speechBubble: ragActiveNow ? `RRF k=10 (${liveCitations.length} chunks)` : null,
      pendingApproval: false,
    },
  ];

  // Add the 4 Artisan Workers corresponding to Workbench 1..4
  const workerHues: readonly ("teal" | "brass" | "coral" | "emerald")[] = ["teal", "brass", "coral", "emerald"];
  for (let i = 0; i < 4; i++) {
    const bench = workbenchStations[i]!;
    const step = benchStep(subtasks, i);
    const toDais = step !== null && headsToDais(step);

    // When planning or awaiting plan approval, workers gather near the drafting table or sit ready;
    // when their step is running with 0 tool calls yet, they walk from drafting-table to their workbench!
    const stepCalls = step ? toolCalls.filter((c) => c.subtaskId === step.id) : [];
    const justDispatched = Boolean(step && step.state === "running" && stepCalls.length === 0);

    agents.push({
      id: `agent-worker-${i + 1}`,
      name: `Artisan-${i + 1}`,
      role: bench.roleTitle,
      accentHue: workerHues[i]!,
      homeStation: bench.id,
      targetStation: planning ? "drafting-table" : toDais ? "escapement-core" : bench.id,
      posture: planning
        ? "reading"
        : justDispatched && !toDais
          ? "walking"
          : step
            ? mapSubtaskPosture(step.state)
            : "idle",
      speechBubble:
        step?.state === "deferred"
          ? `Over to ${escalationModel ?? "the bigger model"}`
          : step?.state === "blocked_on_approval"
          ? `⚑ Approval needed (${bench.pendingCall?.name ?? "tool"})`
          : step?.state === "running"
            ? trimLine(step.goal, 28)
            : null,
      pendingApproval: step?.state === "blocked_on_approval",
    });
  }

  // 9. Recommended Focus & Pending Approval Priority
  const approvalBench = workbenchStations.find((w) => w.beacon === "approval") ?? null;
  const runningBench = workbenchStations.find((w) => w.beacon === "active") ?? null;
  const pendingApprovalStationId: StationId | null =
    approvalBench?.id ?? (planReview ? "drafting-table" : null);

  const recommendedFocusStationId: StationId =
    pendingApprovalStationId ??
    (verifyingTask || palActiveNow
      ? "pal-forge"
      : runningBench
        ? runningBench.id
        : planning
          ? "drafting-table"
          : ragActiveNow
            ? "rag-archive"
            : draft
              ? "dialogue-desk"
              : "escapement-core");

  const counts = gearTrainCounts(subtasks);
  const gearTrain: GearTrainState = {
    ...counts,
    boardLine: gearTrainBoardLine(counts, STATUS_BOARD.cells),
    escalationModel,
  };

  return {
    gearTrain,
    escapement,
    stations,
    agents,
    activeWorkspaceName: activeWorkspace?.name ?? null,
    indexedChunks,
    pendingApprovalStationId,
    recommendedFocusStationId,
  };
}
