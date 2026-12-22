import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { BackgroundStatus } from "@co/core";
import { z } from "zod";

/** Combinations the user can pick from. AltGr types characters on many keyboards, so Ctrl+Alt+letter isn't offered. */
export const HOTKEYS = ["Control+Shift+Space", "Control+Alt+Space", "Control+Shift+F12"] as const;
export const Hotkey = z.enum(HOTKEYS);
export type Hotkey = z.infer<typeof Hotkey>;

const DesktopSettings = z.object({
  schemaVersion: z.literal(1),
  /** Closing the window keeps the app running when there is something to run. */
  keepRunning: z.boolean(),
  /** The user has been told what closing the window does. */
  explained: z.boolean(),
  hotkey: Hotkey,
});
export type DesktopSettings = z.infer<typeof DesktopSettings>;

const DEFAULTS: DesktopSettings = { schemaVersion: 1, keepRunning: true, explained: false, hotkey: "Control+Shift+Space" };

export function loadSettings(file: string): DesktopSettings {
  try {
    const parsed = DesktopSettings.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(file: string, settings: DesktopSettings): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings));
  renameSync(tmp, file);
}

/** What closing the window does. `null` status: the server doesn't answer, so there is nothing to keep alive. */
export function onWindowClose(status: BackgroundStatus | null, settings: DesktopSettings): "quit" | "hide" | "explain" | "confirm_quit" {
  if (!status || (status.schedulesOn === 0 && status.activeGoals.length === 0)) return "quit";
  if (!settings.keepRunning) return status.activeGoals.length > 0 ? "confirm_quit" : "quit";
  return settings.explained ? "hide" : "explain";
}

const RELOADS = 3;
const RELOADS_WITHIN_MS = 5 * 60_000;

/** Whether to load the page again after it crashed, given when that was done before. A page that keeps crashing is left alone. */
export function mayReload(before: readonly number[], now: number): boolean {
  return before.filter((t) => now - t < RELOADS_WITHIN_MS).length < RELOADS;
}

const shorten = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const inQuotes = (goal: string) => `“${shorten(goal.replace(/\s+/g, " "), 80)}”`;

/** Names what would be cut off, so "Quit" is an informed choice. */
export function runningInWords(goals: readonly string[]): string {
  const [first, ...rest] = goals;
  return first === undefined ? "" : `${inQuotes(first)}${rest.length ? ` and ${rest.length} more` : ""} ${rest.length ? "are" : "is"} still running.`;
}

/** "today at 08:00", "tomorrow at 08:00", "Mon at 08:00". */
export function whenInWords(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const days = Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : at.toLocaleDateString("en-GB", { weekday: "short" });
  return `${day} at ${time}`;
}

/** Windows cuts a tray tooltip at 127 characters, so the most useful line comes first. */
export function trayTooltip(status: BackgroundStatus | null, now: Date): string {
  const lines = ["Clockwork Orchestrator"];
  if (status) {
    if (status.activeGoals.length > 0) lines.push(status.activeGoals.length === 1 ? "Working on a task" : `Working on ${status.activeGoals.length} tasks`);
    if (status.toReview > 0) lines.push(`${status.toReview} email change${status.toReview === 1 ? "" : "s"} to review`);
    if (status.nextRunAt) lines.push(`Next task ${whenInWords(status.nextRunAt, now)}`);
    if (status.lastSkip) lines.push("A scheduled run was skipped");
  }
  return shorten(lines.join("\n"), 127);
}
