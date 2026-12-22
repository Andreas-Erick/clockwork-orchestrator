import type { StationDescriptor } from "./atelier-state.ts";

/**
 * Pure rules for the hall's "living" details, kept free of three.js so they are unit-tested:
 * what the split-flap board says, which stations a pneumatic capsule should fly to, and how
 * fast the wall gears turn.
 */

const BUSY: ReadonlySet<StationDescriptor["beacon"]> = new Set(["active", "thinking", "plan", "approval"]);

/**
 * One line per busy station (the core excluded: its state is the gears), most urgent first. `leadLine` (the
 * Gear Train summary) goes first when given.
 */
export function statusBoardLines(stations: readonly StationDescriptor[], leadLine: string | null = null): string[] {
  const rank = (b: StationDescriptor["beacon"]) => (b === "approval" ? 0 : b === "plan" ? 1 : b === "active" ? 2 : 3);
  const busy = stations.filter((s) => s.id !== "escapement-core" && BUSY.has(s.beacon)).sort((a, b) => rank(a.beacon) - rank(b.beacon));
  const lead = leadLine ? [leadLine] : [];
  if (busy.length === 0) return lead.length > 0 ? lead : ["ALL STATIONS IDLE  ·  READY FOR WORK"];
  return [...lead, ...busy.map((s) => {
    const state = s.beacon === "approval" ? "NEEDS YOUR OK" : s.beacon === "plan" ? "PLAN READY" : s.beacon === "thinking" ? "THINKING" : "WORKING";
    return `${s.label.toUpperCase()}  ·  ${state}${s.headline ? `  ·  ${s.headline.toUpperCase()}` : ""}`;
  })];
}

export interface GearTrainCounts {
  /** Worker steps in progress at the same time (parallel benches). */
  readonly benchesRunning: number;
  /** Steps handed to the escalation model, or waiting on one that was, until the large model is loaded. */
  readonly waiting: number;
  /** Escalated steps the large model is working on now. */
  readonly onLargeModel: number;
}

/**
 * The board's Gear Train line, e.g. "2 BENCHES RUNNING  ·  1 WAITING ON GEAR SWAP", or null when there is
 * nothing beyond a single running step to report. Fits `cells`: tighter separators first, then the least
 * important parts are dropped (whole words, never mid-word).
 */
export function gearTrainBoardLine(c: GearTrainCounts, cells: number): string | null {
  if (c.benchesRunning < 2 && c.waiting === 0 && c.onLargeModel === 0) return null;
  const parts: string[] = [];
  if (c.benchesRunning > 0) parts.push(`${c.benchesRunning} BENCH${c.benchesRunning === 1 ? "" : "ES"} RUNNING`);
  if (c.onLargeModel > 0) parts.push(`${c.onLargeModel} ON THE LARGE MODEL`);
  if (c.waiting > 0) parts.push(`${c.waiting} WAITING ON GEAR SWAP`);
  for (let n = parts.length; n > 0; n--) {
    for (const sep of ["  ·  ", " · "]) {
      const line = parts.slice(0, n).join(sep);
      if (line.length <= cells) return line;
    }
  }
  return boardCells(parts[0]!, cells).trimEnd();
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

/** Hand rotations about +z for a clock whose hands are built pointing at 12 (+y): clockwise is negative. */
export function clockAngles(now: Date): { readonly hour: number; readonly minute: number; readonly second: number } {
  const TURN = Math.PI * 2;
  const m = now.getMinutes() + now.getSeconds() / 60;
  const h = (now.getHours() % 12) + m / 60;
  return { hour: -(h / 12) * TURN, minute: -(m / 60) * TURN, second: -(now.getSeconds() / 60) * TURN };
}
