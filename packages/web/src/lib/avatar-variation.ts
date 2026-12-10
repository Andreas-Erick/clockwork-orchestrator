/**
 * Per-agent idle variation, so a floor of identical avatars never moves in lockstep.
 *
 * Deterministic per agent id (stable across reloads and theme switches) and WebGL-free,
 * so it can be unit-tested; AtelierFloor applies it to the AnimationMixer and head bone.
 */

export interface IdleVariation {
  /** Where in the clip this agent starts, as a fraction of its duration (0..1). */
  readonly startFraction: number;
  /** Playback speed multiplier for the idle clip. */
  readonly timeScale: number;
  /** Which of the available idle clips this agent prefers (taken modulo the count). */
  readonly clipSlot: number;
  /** Head look-around: radians of yaw at the extremes, and cycles per second. */
  readonly lookYaw: number;
  readonly lookFreq: number;
  /** Phase offset (radians) for the look-around, so heads turn at different moments. */
  readonly lookPhase: number;
}

/** FNV-1a 32-bit: small, fast and well spread for short ids. */
function hash32(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic stream of floats in [0, 1) derived from one seed (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function idleVariation(agentId: string, slotIndex: number): IdleVariation {
  const next = rng(hash32(agentId));
  return {
    // Golden-ratio steps by slot keep any 8 agents ≥ ~0.09 apart in the clip; the small jitter
    // (< half that gap) just stops the spacing looking mechanical.
    startFraction: (slotIndex * 0.618034 + next() * 0.035) % 1,
    timeScale: 0.86 + next() * 0.28,
    clipSlot: slotIndex,
    lookYaw: 0.18 + next() * 0.22,
    lookFreq: 0.07 + next() * 0.09,
    lookPhase: next() * Math.PI * 2,
  };
}

/**
 * Picks this agent's clip for a posture keyword ("idle", "walk", ...). With several matching
 * clips, agents spread across them by clipSlot; with none, falls back to the first clip.
 */
export function pickClipName(
  clipNames: readonly string[],
  keyword: string,
  clipSlot: number,
): string | null {
  if (clipNames.length === 0) return null;
  const matches = clipNames.filter((n) => n.toLowerCase().includes(keyword));
  if (matches.length === 0) return clipNames[0]!;
  return matches[((clipSlot % matches.length) + matches.length) % matches.length]!;
}

/**
 * Head yaw/pitch for the idle look-around at time t: mostly still, with slow glances to one
 * side then the other. Yaw stays within ±lookYaw, pitch within a few degrees.
 */
export function idleLook(v: IdleVariation, t: number): { yaw: number; pitch: number } {
  const s = Math.sin(t * v.lookFreq * Math.PI * 2 + v.lookPhase);
  // Cubing the sine holds the head near centre longer and makes the glance itself brisk.
  const yaw = v.lookYaw * s * s * s;
  const pitch = 0.05 * Math.sin(t * v.lookFreq * 1.7 * Math.PI * 2 + v.lookPhase * 1.3);
  return { yaw, pitch };
}
