import { describe, expect, it } from "vitest";
import { EngineStatus, TaskView, Workspace } from "@co/core";
import { deriveAtelierScene } from "../src/lib/atelier-state.ts";
import { isValidGlbHeader } from "../src/lib/avatar-store.ts";
import type { Draft } from "../src/state/useThread.ts";

function makeStatus(overrides: Partial<EngineStatus> = {}): EngineStatus {
  return EngineStatus.parse({
    gpu: {
      name: "NVIDIA GeForce RTX 5090 Laptop GPU",
      usedMb: 18_432,
      totalMb: 24_576,
      utilizationPct: 72,
      temperatureC: 66,
      powerWatts: 135,
    },
    resident: [{ provider: "ollama", model: "qwen3.8:27b", reportedVramBytes: 17_000_000_000 }],
    queueDepth: 0,
    pendingGates: 0,
    activeRequest: null,
    swap: null,
    vramBreakdown: {
      weightsMb: 15_200,
      kvCacheMb: 1_800,
      computeMb: 600,
      displayOsMb: 832,
      freeMb: 6_144,
      spilloverRisk: false,
      kvPrecision: "q8_0",
    },
    coTenancy: {
      kvCacheQuantized: true,
      flashAttentionEnabled: true,
      runnerPriorityOptimized: true,
      spilloverDetected: false,
      recommendations: [],
    },
    ...overrides,
  });
}

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return {
    phase: "streaming",
    queuePosition: 0,
    content: "",
    thinking: "",
    usage: null,
    palCalls: [],
    mailLookups: [],
    ragCitations: [],
    ragMode: null,
    verificationNote: null,
    startedAt: 1_000,
    ...overrides,
  };
}

describe("3D Clockwork Atelier deterministic telemetry & agent choreography", () => {
  it("projects GPU Escapement RPM, 4-part VRAM ratios, and WDDM spillover warnings accurately", () => {
    const idleScene = deriveAtelierScene({
      status: makeStatus(),
      connected: true,
      selectedModel: "qwen3.8:27b",
      draft: null,
      messages: [],
      conversation: null,
      activeTask: null,
      recentRuns: [],
      activeWorkspace: null,
    });

    expect(idleScene.escapement.rpm).toBeCloseTo(2.5, 1);
    expect(idleScene.escapement.weightsRatio).toBeGreaterThan(0.6);
    expect(idleScene.escapement.kvRatio).toBeGreaterThan(0.05);
    expect(idleScene.escapement.spillover).toBe(false);

    const busySpillScene = deriveAtelierScene({
      status: makeStatus({
        activeRequest: { provider: "ollama", model: "qwen3.8:27b", startedAt: "2026-12-10T00:00:00Z" },
        coTenancy: {
          kvCacheQuantized: false,
          flashAttentionEnabled: true,
          runnerPriorityOptimized: false,
          spilloverDetected: true,
          recommendations: ["Reduce numCtx"],
        },
      }),
      connected: true,
      selectedModel: "qwen3.8:27b",
      draft: makeDraft({
        content: "Generating fast",
        usage: { promptTokens: 200, completionTokens: 80, totalDurationMs: 1500, tokensPerSecond: 52 },
      }),
      messages: [],
      conversation: null,
      activeTask: null,
      recentRuns: [],
      activeWorkspace: null,
    });

    expect(busySpillScene.escapement.rpm).toBeGreaterThan(50);
    expect(busySpillScene.escapement.spillover).toBe(true);
    const core = busySpillScene.stations.find((s) => s.id === "escapement-core");
    expect(core?.beacon).toBe("error");
    expect(core?.badge).toBe("PCIe Spillover");
  });

  it("choreographs Synthesist, Curator, and Verifier across RAG Archive, PAL Forge, and Synthesis Console", () => {
    // 1. RAG retrieval before text streaming: Synthesist walks to RAG Archive
    const ragScene = deriveAtelierScene({
      status: makeStatus(),
      connected: true,
      selectedModel: "qwen3.8:27b",
      draft: makeDraft({
        ragMode: "hybrid",
        ragCitations: [{ source: "packages/server/src/chat.ts", startLine: 10, endLine: 32, score: 0.91, snippet: "classifyCognitiveEffort" }],
      }),
      messages: [],
      conversation: null,
      activeTask: null,
      recentRuns: [],
      activeWorkspace: Workspace.parse({
        id: "00000000-0000-4000-8000-000000000001",
        name: "Clockwork",
        path: "C:/repo",
        readOnly: false,
        createdAt: "2026-12-10T00:00:00Z",
        indexedChunks: 140,
      }),
    });

    const synthesist = ragScene.agents.find((a) => a.id === "agent-synthesist");
    const curator = ragScene.agents.find((a) => a.id === "agent-curator");
    expect(synthesist?.targetStation).toBe("rag-archive");
    expect(synthesist?.posture).toBe("walking");
    expect(curator?.posture).toBe("reading");
    expect(ragScene.recommendedFocusStationId).toBe("rag-archive");

    // 2. PAL execution: Verifier moves to deliver deterministic result
    const palScene = deriveAtelierScene({
      status: makeStatus(),
      connected: true,
      selectedModel: "qwen3.8:27b",
      draft: makeDraft({
        content: "Computing invoice total...",
        palCalls: [{ tool: "compute_js", code: "17 * 189.4", output: "3219.8", durationMs: 14 }],
      }),
      messages: [],
      conversation: null,
      activeTask: null,
      recentRuns: [],
      activeWorkspace: null,
    });

    const verifier = palScene.agents.find((a) => a.id === "agent-verifier");
    expect(verifier?.targetStation).toBe("dialogue-desk");
    expect(verifier?.posture).toBe("computing");
    expect(palScene.recommendedFocusStationId).toBe("pal-forge");
  });

  it("prioritizes pending Approval Gates on surgical Workbenches and attaches live tool diffs", () => {
    const taskId = "00000000-0000-4000-8000-000000000010";
    const sub1 = "00000000-0000-4000-8000-000000000011";
    const sub2 = "00000000-0000-4000-8000-000000000012";
    const callId = "00000000-0000-4000-8000-000000000013";

    const taskView = TaskView.parse({
      task: {
        id: taskId,
        goal: "Refactor parser and add unit test",
        workspaceId: "00000000-0000-4000-8000-000000000001",
        provider: "ollama",
        model: "qwen3.8:27b",
        state: "awaiting_tool_approval",
        plan: {
          reasoning: "Locate usages first, then apply surgical patch.",
          subtasks: [
            { goal: "Search parser usages", tools: ["fs_search"], check: { kind: "none" } },
            { goal: "Patch parser edge case", tools: ["fs_edit"], check: { kind: "file_exists", path: "src/parser.ts" } },
          ],
        },
        summary: null,
        error: null,
        stage: "Step 2 awaiting approval",
        createdAt: "2026-12-10T00:00:00Z",
        updatedAt: "2026-12-10T00:01:00Z",
      },
      subtasks: [
        {
          id: sub1,
          taskId,
          index: 0,
          goal: "Search parser usages",
          tools: ["fs_search"],
          check: { kind: "none" },
          state: "succeeded",
          iterations: 1,
          tokensUsed: 900,
          attempts: 1,
          summary: "Found 3 references",
          error: null,
          startedAt: "2026-12-10T00:00:05Z",
          finishedAt: "2026-12-10T00:00:15Z",
        },
        {
          id: sub2,
          taskId,
          index: 1,
          goal: "Patch parser edge case",
          tools: ["fs_edit"],
          check: { kind: "file_exists", path: "src/parser.ts" },
          state: "blocked_on_approval",
          iterations: 2,
          tokensUsed: 1450,
          attempts: 1,
          summary: null,
          error: null,
          startedAt: "2026-12-10T00:00:16Z",
          finishedAt: null,
        },
      ],
      toolCalls: [
        {
          id: callId,
          taskId,
          subtaskId: sub2,
          name: "fs_edit",
          args: { path: "src/parser.ts", target: "old()", replacement: "fixed()" },
          mutating: true,
          status: "pending_approval",
          preview: {
            kind: "write",
            path: "src/parser.ts",
            workspace: "Clockwork",
            diff: "- old()\n+ fixed()",
            added: 1,
            removed: 1,
            isNew: false,
            proposedContent: "fixed()\n",
          },
          output: null,
          denyReason: null,
          createdAt: "2026-12-10T00:00:25Z",
          decidedAt: null,
        },
      ],
      instinctsApplied: ["Use .ts extensions"],
    });

    const scene = deriveAtelierScene({
      status: makeStatus({ pendingGates: 1 }),
      connected: true,
      selectedModel: "qwen3.8:27b",
      draft: null,
      messages: [],
      conversation: null,
      activeTask: taskView,
      recentRuns: [],
      activeWorkspace: null,
    });

    expect(scene.pendingApprovalStationId).toBe("workbench-2");
    expect(scene.recommendedFocusStationId).toBe("workbench-2");

    const wb2 = scene.stations.find((s) => s.id === "workbench-2");
    expect(wb2?.beacon).toBe("approval");
    expect(wb2?.pendingCall?.id).toBe(callId);
    expect(wb2?.screenLines.join(" ")).toContain("+1 / -1");

    const artisan2 = scene.agents.find((a) => a.id === "agent-worker-2");
    expect(artisan2?.posture).toBe("awaiting_approval");
    expect(artisan2?.pendingApproval).toBe(true);
  });

  it("validates binary glTF 2.0 (.glb) headers before persisting custom avatars", () => {
    const valid = new ArrayBuffer(24);
    const dv = new DataView(valid);
    dv.setUint32(0, 0x46546c67, true); // "glTF"
    dv.setUint32(4, 2, true); // version 2
    dv.setUint32(8, 24, true); // byte length
    expect(isValidGlbHeader(valid)).toBe(true);

    const invalid = new ArrayBuffer(24);
    new DataView(invalid).setUint32(0, 0x12345678, true);
    expect(isValidGlbHeader(invalid)).toBe(false);
    expect(isValidGlbHeader(new ArrayBuffer(4))).toBe(false);
  });
});
