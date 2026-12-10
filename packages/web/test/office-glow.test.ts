import { describe, expect, it } from "vitest";
import type { AgentPosture, BeaconKind } from "../src/lib/atelier-state.ts";
import { glowIntensity, glowModeForBeacon, glowModeForPosture, glowParams, type GlowMode } from "../src/lib/office-glow.ts";

const ALL_MODES: readonly GlowMode[] = ["idle", "thinking", "executing", "attention", "fault"];

describe("office glow mapping", () => {
  it("maps the three named task states for agents", () => {
    expect(glowModeForPosture("idle")).toBe("idle");
    expect(glowModeForPosture("thinking")).toBe("thinking");
    for (const p of ["typing", "computing", "reading"] as const satisfies readonly AgentPosture[]) {
      expect(glowModeForPosture(p)).toBe("executing");
    }
  });

  it("escalates approval waits and alerts instead of looking idle", () => {
    expect(glowModeForPosture("awaiting_approval")).toBe("attention");
    expect(glowModeForPosture("alert")).toBe("fault");
    expect(glowModeForBeacon("approval")).toBe("attention");
    expect(glowModeForBeacon("plan")).toBe("attention");
    expect(glowModeForBeacon("error")).toBe("fault");
  });

  it("maps desk beacons so an executing tool reads differently from thinking", () => {
    const cases: ReadonlyArray<readonly [BeaconKind, GlowMode]> = [
      ["none", "idle"],
      ["ok", "idle"],
      ["thinking", "thinking"],
      ["active", "executing"],
    ];
    for (const [beacon, mode] of cases) expect(glowModeForBeacon(beacon)).toBe(mode);
    expect(glowParams("thinking").colorKey).not.toBe(glowParams("executing").colorKey);
    expect(glowParams("thinking").pattern).not.toBe(glowParams("executing").pattern);
  });

  it("keeps every mode's intensity inside [base, 1] across the strip and over time", () => {
    for (const mode of ALL_MODES) {
      const p = glowParams(mode);
      expect(p.base + p.amp).toBeLessThanOrEqual(1);
      for (let t = 0; t < 4; t += 0.137) {
        for (let u = 0; u <= 1; u += 0.05) {
          const v = glowIntensity(p, u, t);
          expect(v).toBeGreaterThanOrEqual(p.base - 1e-9);
          expect(v).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("idle is dimmer at peak than executing, so busy desks stand out", () => {
    const peak = (mode: GlowMode) => glowParams(mode).base + glowParams(mode).amp;
    expect(peak("idle")).toBeLessThan(peak("executing"));
    expect(peak("idle")).toBeLessThan(peak("thinking"));
  });

  it("thinking sweeps along the strip: the bright spot moves with time", () => {
    const p = glowParams("thinking");
    const brightest = (t: number) => {
      let best = 0;
      let bestU = 0;
      for (let u = 0; u <= 1; u += 0.01) {
        const v = glowIntensity(p, u, t);
        if (v > best) [best, bestU] = [v, u];
      }
      return bestU;
    };
    const a = brightest(0.2);
    const b = brightest(0.6);
    expect(Math.abs(a - b)).toBeGreaterThan(0.15);
  });

  it("executing chases in segments: neighbouring segments differ at one instant", () => {
    const p = glowParams("executing");
    const values = new Set<number>();
    for (let seg = 0; seg < 8; seg++) values.add(Number(glowIntensity(p, (seg + 0.5) / 8, 0.1).toFixed(3)));
    expect(values.size).toBe(2);
  });
});
