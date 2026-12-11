import { describe, expect, it } from "vitest";
import { SUBTASK_TRANSITIONS, TaskView, type ModelRef, type SubtaskState } from "@co/core";
import { deriveAtelierScene, gearTrainCounts, headsToDais } from "../src/lib/atelier-state.ts";
import { STEP_VIEW, buildTaskRoles, confidenceLabel, dependencyNote, modelOptionValue, parseModelOption, rolesSummary, stepView } from "../src/lib/gear-train.ts";
import { AISLE_LANE_X, CORE_AGENT_SLOT, DAIS, DAIS_FRONT_Z, HALL_WORKBENCHES, STATUS_BOARD, coreAgentSlot, hallWaypoint, type Vec2 } from "../src/lib/hall-layout.ts";
import { boardCells, gearTrainBoardLine, statusBoardLines } from "../src/lib/hall-motion.ts";
import type { StationDescriptor } from "../src/lib/atelier-state.ts";

const planner: ModelRef = { provider: "ollama", model: "qwen3:32b" };
const small: ModelRef = { provider: "ollama", model: "qwen3:4b" };
const large: ModelRef = { provider: "llamacpp", model: "big-70b" };
const installed = [planner, small, large];

describe("step labels", () => {
  it("has an icon and a plain label for every subtask state, deferred included", () => {
    for (const state of Object.keys(SUBTASK_TRANSITIONS) as SubtaskState[]) {
      expect(stepView(state).label.length).toBeGreaterThan(0);
      expect(stepView(state).icon.length).toBeGreaterThan(0);
    }
    expect(STEP_VIEW.deferred.label).toBe("Waiting for the bigger model");
  });
});

describe("roles in the create-task request", () => {
  it("sends no roles when nothing is picked (one model does everything)", () => {
    expect(buildTaskRoles(planner, { worker: null, escalation: null }, installed)).toBeUndefined();
  });

  it("sends only the roles that are set", () => {
    expect(buildTaskRoles(planner, { worker: small, escalation: null }, installed)).toEqual({ worker: small });
    expect(buildTaskRoles(planner, { worker: null, escalation: large }, installed)).toEqual({ escalation: large });
    expect(buildTaskRoles(planner, { worker: small, escalation: large }, installed)).toEqual({ worker: small, escalation: large });
  });

  it("drops a role equal to the planner and a model that is no longer installed", () => {
    expect(buildTaskRoles(planner, { worker: planner, escalation: null }, installed)).toBeUndefined();
    const gone: ModelRef = { provider: "ollama", model: "removed:1b" };
    expect(buildTaskRoles(planner, { worker: gone, escalation: large }, installed)).toEqual({ escalation: large });
    // same model name on another engine is a different model
    expect(buildTaskRoles(planner, { worker: { provider: "lmstudio", model: "qwen3:4b" }, escalation: null }, installed)).toBeUndefined();
  });

  it("round-trips select values and rejects unknown ones", () => {
    expect(parseModelOption(modelOptionValue(large), installed)).toEqual(large);
    expect(parseModelOption("", installed)).toBeNull();
    expect(parseModelOption("ollama|nope", installed)).toBeNull();
  });
});

describe("run ledger notes", () => {
  it("says nothing for the usual chain of earlier steps", () => {
    expect(dependencyNote(0, [])).toBeNull();
    expect(dependencyNote(3, [0, 1, 2])).toBeNull();
  });

  it("names the steps a step waits for when it isn't the usual chain", () => {
    expect(dependencyNote(2, [])).toBe("Doesn't wait for other steps");
    expect(dependencyNote(2, [0])).toBe("After step 1");
    expect(dependencyNote(4, [2, 0])).toBe("After steps 1 and 3");
    expect(dependencyNote(5, [0, 1, 3])).toBe("After steps 1, 2 and 4");
  });

  it("shows confidence as a clamped percentage", () => {
    expect(confidenceLabel(0.824)).toBe("82% sure");
    expect(confidenceLabel(1.4)).toBe("100% sure");
    expect(confidenceLabel(-1)).toBe("0% sure");
  });

  it("summarises the roles for the run header", () => {
    expect(rolesSummary(null)).toBeNull();
    expect(rolesSummary({})).toBeNull();
    expect(rolesSummary({ worker: small })).toBe("Steps on qwen3:4b");
    expect(rolesSummary({ escalation: large })).toBe("Hard steps on big-70b");
    expect(rolesSummary({ worker: small, escalation: large })).toBe("Steps on qwen3:4b · hard steps on big-70b");
  });
});

// ---------- 3D floor ----------

const TASK_ID = "00000000-0000-4000-8000-0000000000aa";
const subId = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`;

function view(steps: readonly { state: SubtaskState; escalated?: boolean; reason?: string }[]): TaskView {
  return TaskView.parse({
    task: {
      id: TASK_ID,
      goal: "Summarise the folder",
      workspaceId: "00000000-0000-4000-8000-000000000001",
      provider: planner.provider,
      model: planner.model,
      roles: { worker: small, escalation: large },
      state: "running",
      plan: null,
      summary: null,
      error: null,
      stage: null,
      createdAt: "2026-12-11T00:00:00Z",
      updatedAt: "2026-12-11T00:00:00Z",
    },
    subtasks: steps.map((s, i) => ({
      id: subId(i),
      taskId: TASK_ID,
      index: i,
      goal: `Step goal ${i + 1}`,
      tools: ["fs_read"],
      check: { kind: "none" },
      dependsOn: [],
      state: s.state,
      model: s.escalated ? large.model : small.model,
      escalated: s.escalated ?? false,
      escalationReason: s.reason ?? null,
      iterations: 0,
      tokensUsed: 0,
      attempts: 1,
      summary: null,
      error: null,
      startedAt: null,
      finishedAt: null,
    })),
    toolCalls: [],
  });
}

function scene(v: TaskView) {
  return deriveAtelierScene({
    status: null,
    connected: true,
    selectedModel: planner.model,
    draft: null,
    messages: [],
    conversation: null,
    activeTask: v,
    recentRuns: [],
    activeWorkspace: null,
  });
}

describe("Gear Train on the floor", () => {
  it("sends a step to the dais while it is handed over or running on the large model, and home after", () => {
    expect(headsToDais({ state: "deferred", escalated: false })).toBe(true);
    expect(headsToDais({ state: "running", escalated: true })).toBe(true);
    expect(headsToDais({ state: "blocked_on_approval", escalated: true })).toBe(true);
    expect(headsToDais({ state: "succeeded", escalated: true })).toBe(false);
    expect(headsToDais({ state: "running", escalated: false })).toBe(false);
  });

  it("walks the escalated step's agent to the core station and marks its bench", () => {
    const s = scene(view([{ state: "succeeded" }, { state: "deferred", reason: "Step 2 failed its check twice." }, { state: "running" }]));
    const agent = s.agents.find((a) => a.id === "agent-worker-2")!;
    expect(agent.targetStation).toBe("escapement-core");
    expect(agent.speechBubble).toBe("Over to big-70b");
    expect(s.agents.find((a) => a.id === "agent-worker-3")!.targetStation).toBe("workbench-3");
    const bench = s.stations.find((st) => st.id === "workbench-2")!;
    expect(bench.badge).toBe("Gear swap");
    expect(bench.beacon).toBe("thinking");
    expect(bench.screenLines[0]).toBe("Waiting for big-70b");

    const done = scene(view([{ state: "succeeded" }, { state: "succeeded", escalated: true }, { state: "succeeded" }]));
    expect(done.agents.find((a) => a.id === "agent-worker-2")!.targetStation).toBe("workbench-2");
  });

  it("counts parallel benches, hand-overs and large-model steps for the board", () => {
    const s = scene(view([{ state: "running" }, { state: "running" }, { state: "deferred" }, { state: "running", escalated: true }]));
    expect(gearTrainCounts(view([{ state: "running" }, { state: "running" }, { state: "deferred" }]).subtasks)).toEqual({
      benchesRunning: 2,
      waiting: 1,
      onLargeModel: 0,
    });
    expect(s.gearTrain).toMatchObject({ benchesRunning: 2, waiting: 1, onLargeModel: 1, escalationModel: "big-70b" });
    expect(s.gearTrain.boardLine).not.toBeNull();
    expect(s.gearTrain.boardLine!.length).toBeLessThanOrEqual(STATUS_BOARD.cells);
  });
});

describe("dais slots and the walk there", () => {
  it("lines agents up on the floor in front of the dais, spaced apart and never past its edges", () => {
    const xs = [0, 1, -1, 2, -2, 9, -9].map((o) => coreAgentSlot(o));
    for (const p of xs) {
      expect(p.z).toBe(CORE_AGENT_SLOT.z);
      expect(p.z).toBeGreaterThan(DAIS_FRONT_Z);
      expect(Math.abs(p.x)).toBeLessThan(DAIS.width / 2);
    }
    const first = xs.slice(0, 5).map((p) => p.x);
    expect(new Set(first).size).toBe(5);
  });

  it("walks from every bench to the dais through the aisle lane, never across other benches", () => {
    for (const b of HALL_WORKBENCHES) {
      const start: Vec2 = { x: b.pos.x + Math.sign(-b.pos.x) * 0.9, z: b.pos.z };
      const target = coreAgentSlot(1);
      let at = start;
      const path: Vec2[] = [at];
      for (let i = 0; i < 6 && (at.x !== target.x || at.z !== target.z); i++) {
        at = hallWaypoint(at, target);
        path.push(at);
      }
      expect(at).toEqual(target);
      // after leaving the bench, every waypoint stays inside the lane
      for (const p of path.slice(1)) expect(Math.abs(p.x)).toBeLessThanOrEqual(AISLE_LANE_X + 1e-9);
    }
  });
});

const station = (id: StationDescriptor["id"], beacon: StationDescriptor["beacon"], label: string = id): StationDescriptor => ({
  id,
  label,
  beacon,
  roleTitle: "",
  position: { x: 0, y: 0, z: 0 },
  rotationY: 0,
  headline: "",
  screenLines: [],
  badge: null,
  subtaskOrdinal: null,
  pendingCall: null,
});

describe("split-flap Gear Train line", () => {
  it("stays blank for a single running step", () => {
    expect(gearTrainBoardLine({ benchesRunning: 0, waiting: 0, onLargeModel: 0 }, 52)).toBeNull();
    expect(gearTrainBoardLine({ benchesRunning: 1, waiting: 0, onLargeModel: 0 }, 52)).toBeNull();
  });

  it("reports parallel benches and gear swaps in plain counts", () => {
    expect(gearTrainBoardLine({ benchesRunning: 2, waiting: 1, onLargeModel: 0 }, 52)).toBe("2 BENCHES RUNNING  ·  1 WAITING ON GEAR SWAP");
    expect(gearTrainBoardLine({ benchesRunning: 0, waiting: 3, onLargeModel: 0 }, 52)).toBe("3 WAITING ON GEAR SWAP");
    expect(gearTrainBoardLine({ benchesRunning: 1, waiting: 0, onLargeModel: 2 }, 52)).toBe("1 BENCH RUNNING  ·  2 ON THE LARGE MODEL");
  });

  it("tightens separators, then drops whole parts, to fit the board", () => {
    const all = { benchesRunning: 2, waiting: 1, onLargeModel: 1 };
    expect(gearTrainBoardLine(all, 69)).toBe("2 BENCHES RUNNING  ·  1 ON THE LARGE MODEL  ·  1 WAITING ON GEAR SWAP");
    expect(gearTrainBoardLine(all, 65)).toBe("2 BENCHES RUNNING · 1 ON THE LARGE MODEL · 1 WAITING ON GEAR SWAP");
    expect(gearTrainBoardLine(all, 52)).toBe("2 BENCHES RUNNING  ·  1 ON THE LARGE MODEL");
    expect(gearTrainBoardLine(all, 12)).toBe("2 BENCHES R…");
    for (const cells of [8, 20, 40, 52]) expect(gearTrainBoardLine(all, cells)!.length).toBeLessThanOrEqual(cells);
    expect(boardCells(gearTrainBoardLine(all, STATUS_BOARD.cells)!, STATUS_BOARD.cells)).toHaveLength(STATUS_BOARD.cells);
  });

  it("leads the board's rotation, and replaces the idle line when nothing else is busy", () => {
    const lead = "2 BENCHES RUNNING";
    expect(statusBoardLines([station("workbench-1", "active", "Workbench 1")], lead)[0]).toBe(lead);
    expect(statusBoardLines([station("workbench-1", "none")], lead)).toEqual([lead]);
    expect(statusBoardLines([station("workbench-1", "none")])).toEqual(["ALL STATIONS IDLE  ·  READY FOR WORK"]);
  });
});
