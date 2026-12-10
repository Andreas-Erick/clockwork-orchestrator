import { describe, expect, it } from "vitest";
import { idleLook, idleVariation, pickClipName } from "../src/lib/avatar-variation.ts";

const AGENTS = [
  "agent-planner",
  "agent-synthesist",
  "agent-verifier",
  "agent-curator",
  "agent-worker-1",
  "agent-worker-2",
  "agent-worker-3",
  "agent-worker-4",
];

describe("idle variation", () => {
  it("is stable for the same agent, so reloads don't reshuffle the floor", () => {
    expect(idleVariation("agent-planner", 0)).toEqual(idleVariation("agent-planner", 0));
  });

  it("desynchronises the floor: no two agents start within 5% of each other in the clip", () => {
    const starts = AGENTS.map((id, i) => idleVariation(id, i).startFraction).sort((a, b) => a - b);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThan(0.05);
    // and the wrap-around gap
    expect(1 - starts[starts.length - 1]! + starts[0]!).toBeGreaterThan(0.05);
  });

  it("varies playback speed within a natural ±15% band, not all at 1.0", () => {
    const scales = AGENTS.map((id, i) => idleVariation(id, i).timeScale);
    for (const s of scales) {
      expect(s).toBeGreaterThanOrEqual(0.86);
      expect(s).toBeLessThanOrEqual(1.14);
    }
    expect(new Set(scales.map((s) => s.toFixed(3))).size).toBe(AGENTS.length);
  });

  it("keeps the head look-around small and different per agent", () => {
    const a = idleVariation("agent-planner", 0);
    const b = idleVariation("agent-verifier", 2);
    let differs = false;
    for (let t = 0; t < 30; t += 0.25) {
      const la = idleLook(a, t);
      const lb = idleLook(b, t);
      expect(Math.abs(la.yaw)).toBeLessThanOrEqual(a.lookYaw + 1e-9);
      expect(Math.abs(la.pitch)).toBeLessThanOrEqual(0.05 + 1e-9);
      if (Math.abs(la.yaw - lb.yaw) > 0.05) differs = true;
    }
    expect(differs).toBe(true);
  });
});

describe("clip picking", () => {
  const clips = ["Armature|Idle|baselayer", "Armature|Casual_Walk|baselayer", "Armature|Idle_03|baselayer", "Armature|Idle_9|baselayer"];

  it("spreads agents across every available idle clip", () => {
    const picked = new Set([0, 1, 2, 3, 4, 5].map((slot) => pickClipName(clips, "idle", slot)));
    expect(picked).toEqual(new Set(["Armature|Idle|baselayer", "Armature|Idle_03|baselayer", "Armature|Idle_9|baselayer"]));
  });

  it("uses the single idle clip for everyone when only one exists", () => {
    const one = ["Armature|Idle|baselayer", "Armature|Casual_Walk|baselayer"];
    for (let slot = 0; slot < 5; slot++) expect(pickClipName(one, "idle", slot)).toBe("Armature|Idle|baselayer");
  });

  it("falls back to the first clip when nothing matches (e.g. no typing clip exists)", () => {
    expect(pickClipName(clips, "typ", 3)).toBe("Armature|Idle|baselayer");
    expect(pickClipName([], "idle", 0)).toBeNull();
  });
});
