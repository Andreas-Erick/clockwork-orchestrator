import type { StationDescriptor } from "./atelier-state.ts";

/**
 * Pure rules for the hall's "living" details, kept free of three.js so they are unit-tested:
 * what the split-flap board says, which stations a pneumatic capsule should fly to, and how
 * fast the wall gears turn.
 */

const BUSY: ReadonlySet<StationDescriptor["beacon"]> = new Set(["active", "thinking", "plan", "approval"]);

/** One line per busy station (the core excluded: its state is the gears), most urgent first. */
export function statusBoardLines(stations: readonly StationDescriptor[]): string[] {
  const rank = (b: StationDescriptor["beacon"]) => (b === "approval" ? 0 : b === "plan" ? 1 : b === "active" ? 2 : 3);
  const busy = stations.filter((s) => s.id !== "escapement-core" && BUSY.has(s.beacon)).sort((a, b) => rank(a.beacon) - rank(b.beacon));
  if (busy.length === 0) return ["ALL STATIONS IDLE  ·  READY FOR WORK"];
  return busy.map((s) => {
    const state = s.beacon === "approval" ? "NEEDS YOUR OK" : s.beacon === "plan" ? "PLAN READY" : s.beacon === "thinking" ? "THINKING" : "WORKING";
    return `${s.label.toUpperCase()}  ·  ${state}${s.headline ? `  ·  ${s.headline.toUpperCase()}` : ""}`;
  });
}

/** The line shown at time `t` (seconds): the board flips to the next line every `holdSec`. */
export function boardLineAt(lines: readonly string[], t: number, holdSec = 4): string {
  if (lines.length === 0) return "";
  return lines[Math.floor(Math.max(0, t) / holdSec) % lines.length] ?? "";
}

/** Fixed character count of the board: every line is padded or clipped to it so the flaps never reflow. */
export function boardCells(line: string, cells: number): string {
  const clipped = line.length > cells ? `${line.slice(0, cells - 1)}…` : line;
  return clipped.padEnd(cells, " ");
}

/**
 * Stations that just became busy since the previous frame's beacons: each gets a capsule from the dais.
 * Returns the ids in station order; `prev` is updated in place for the next call.
 */
export function newlyBusyStations(stations: readonly StationDescriptor[], prev: Map<string, StationDescriptor["beacon"]>): string[] {
  const launched: string[] = [];
  for (const s of stations) {
    const before = prev.get(s.id);
    if (s.id !== "escapement-core" && before !== undefined && !BUSY.has(before) && BUSY.has(s.beacon)) launched.push(s.id);
    prev.set(s.id, s.beacon);
  }
  return launched;
}

/** Wall-gear speed (rad/s) from the core's RPM: a slow idle drift, faster while generating, still when offline. */
export function wallGearSpeed(rpm: number): number {
  if (rpm <= 0) return 0;
  return 0.12 + (Math.min(90, rpm) / 90) * 1.6;
}

/** Capsule position along the tube (0 = dais end, 1 = the station) for `elapsed` seconds into a flight. */
export function capsuleProgress(elapsed: number, durationSec = 1.8): number | null {
  if (elapsed < 0 || elapsed > durationSec) return null;
  const x = elapsed / durationSec;
  return x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2; // ease in-out: accelerate, then brake at the drop
}
