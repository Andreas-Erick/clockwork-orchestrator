/**
 * Task-state → emissive glow mapping for the 3D office (agent visors, desk status strips).
 *
 * Pure and WebGL-free so it can be unit-tested; the shader in components/office-scene.ts
 * consumes the numbers this module produces.
 */
import type { AgentPosture, BeaconKind } from "./atelier-state.ts";

/** The three task states the brief names, plus the two alert states the floor already signals. */
export type GlowMode = "idle" | "thinking" | "executing" | "attention" | "fault";

/** Palette slot the glow colour is read from, so every theme keeps its own hues. */
export type GlowColorKey = "accent" | "violet" | "warn" | "danger";

/** Shader pattern: 0 = slow breathe, 1 = soft scanning sweep, 2 = fast segmented chase. */
export type GlowPattern = 0 | 1 | 2;

export interface GlowParams {
  readonly colorKey: GlowColorKey;
  readonly pattern: GlowPattern;
  /** Cycles per second of the pattern. */
  readonly speed: number;
  /** Floor of the emissive intensity (0..1). */
  readonly base: number;
  /** Peak added on top of `base` (base + amp ≤ 1). */
  readonly amp: number;
}

const PARAMS: Record<GlowMode, GlowParams> = {
  idle: { colorKey: "accent", pattern: 0, speed: 0.25, base: 0.3, amp: 0.15 },
  thinking: { colorKey: "violet", pattern: 1, speed: 0.6, base: 0.3, amp: 0.55 },
  executing: { colorKey: "accent", pattern: 2, speed: 2.4, base: 0.42, amp: 0.58 },
  attention: { colorKey: "warn", pattern: 0, speed: 1.1, base: 0.35, amp: 0.6 },
  fault: { colorKey: "danger", pattern: 0, speed: 1.8, base: 0.4, amp: 0.55 },
};

export function glowParams(mode: GlowMode): GlowParams {
  return PARAMS[mode];
}

export function glowModeForPosture(posture: AgentPosture): GlowMode {
  switch (posture) {
    case "thinking":
      return "thinking";
    case "typing":
    case "computing":
    case "reading":
      return "executing";
    case "awaiting_approval":
      return "attention";
    case "alert":
      return "fault";
    case "idle":
    case "walking":
    case "celebrating":
      return "idle";
  }
}

export function glowModeForBeacon(beacon: BeaconKind): GlowMode {
  switch (beacon) {
    case "thinking":
      return "thinking";
    case "active":
      return "executing";
    case "approval":
    case "plan":
      return "attention";
    case "error":
      return "fault";
    case "ok":
    case "none":
      return "idle";
  }
}

/**
 * CPU mirror of the shader's brightness at strip coordinate `u` (0..1) and time `t` seconds.
 * Kept in lockstep with GLOW_FRAGMENT in office-scene.ts; the tests pin its behaviour.
 */
export function glowIntensity(params: GlowParams, u: number, t: number): number {
  const phase = t * params.speed;
  let wave: number;
  if (params.pattern === 0) {
    wave = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2);
  } else if (params.pattern === 1) {
    // A soft band travelling along the strip, wrapping at the ends.
    const head = phase - Math.floor(phase);
    const d = Math.min(Math.abs(u - head), 1 - Math.abs(u - head));
    wave = Math.exp(-(d * d) / 0.012);
  } else {
    // Eight segments lit in a chase; each segment on for 3/8 of the cycle.
    const seg = Math.floor(u * 8);
    const local = (phase * 8 - seg) / 8;
    const f = local - Math.floor(local);
    wave = f < 0.375 ? 1 : 0.15;
  }
  return Math.min(1, params.base + params.amp * wave);
}
