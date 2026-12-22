import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BackgroundStatus } from "@co/core";
import { loadSettings, mayReload, onWindowClose, runningInWords, saveSettings, trayTooltip, whenInWords, type DesktopSettings } from "../src/background.ts";

const idle: BackgroundStatus = { schedulesOn: 0, nextRunAt: null, activeGoals: [], toReview: 0, lastSkip: null };
const settings: DesktopSettings = { schemaVersion: 1, keepRunning: true, explained: true, hotkey: "Control+Shift+Space" };

describe("a page that crashed", () => {
  it("is loaded again, but not endlessly when it keeps crashing", () => {
    expect(mayReload([], 1_000)).toBe(true);
    expect(mayReload([1_000, 2_000, 3_000], 4_000)).toBe(false);
    expect(mayReload([1_000, 2_000, 3_000], 400_000)).toBe(true);
  });
});

describe("closing the window", () => {
  it.each([
    ["nothing to run", idle, settings, "quit"],
    ["the server doesn't answer", null, settings, "quit"],
    ["a schedule is on", { ...idle, schedulesOn: 1 }, settings, "hide"],
    ["a task is running", { ...idle, activeGoals: ["g"] }, settings, "hide"],
    ["the first time", { ...idle, schedulesOn: 1 }, { ...settings, explained: false }, "explain"],
    ["the user wants it to quit", { ...idle, schedulesOn: 1 }, { ...settings, keepRunning: false }, "quit"],
    ["quitting would cut off a task", { ...idle, activeGoals: ["g"] }, { ...settings, keepRunning: false }, "confirm_quit"],
  ] satisfies [string, BackgroundStatus | null, DesktopSettings, ReturnType<typeof onWindowClose>][])("%s", (_name, status, s, expected) => {
    expect(onWindowClose(status, s)).toBe(expected);
  });
});

describe("tray wording", () => {
  const now = new Date(2026, 11, 22, 7, 0);
  it("says when the next task starts", () => {
    expect(whenInWords(new Date(2026, 11, 22, 8, 0).toISOString(), now)).toBe("today at 08:00");
    expect(whenInWords(new Date(2026, 11, 23, 8, 0).toISOString(), now)).toBe("tomorrow at 08:00");
    expect(whenInWords(new Date(2026, 11, 25, 8, 5).toISOString(), now)).toBe("Fri at 08:05");
  });
  it("fits in the 127 characters Windows shows", () => {
    const busy = { schedulesOn: 2, nextRunAt: new Date(2026, 11, 23, 8, 0).toISOString(), activeGoals: ["a", "b"], toReview: 12, lastSkip: "x" };
    const tip = trayTooltip(busy, now);
    expect(tip.length).toBeLessThanOrEqual(127);
    expect(tip).toContain("12 email changes to review");
    expect(tip).toContain("Next task tomorrow at 08:00");
    expect(trayTooltip(null, now)).toBe("Clockwork Orchestrator");
  });
  it("names what quitting would cut off", () => {
    expect(runningInWords(["Sort my inbox"])).toBe("“Sort my inbox” is still running.");
    expect(runningInWords(["Sort my inbox", "b", "c"])).toBe("“Sort my inbox” and 2 more are still running.");
  });
});

describe("desktop settings", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "co-desk-"));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  it("survive a restart, and a damaged file falls back to the defaults", () => {
    const file = path.join(dir, "desktop-settings.json");
    expect(loadSettings(file)).toMatchObject({ keepRunning: true, explained: false });
    saveSettings(file, { ...settings, keepRunning: false, hotkey: "Control+Alt+Space" });
    expect(loadSettings(file)).toMatchObject({ keepRunning: false, hotkey: "Control+Alt+Space" });
    expect(readdirSync(dir)).toEqual(["desktop-settings.json"]);
    writeFileSync(file, '{"schemaVersion":1,"hotkey":"Win+L"');
    expect(loadSettings(file)).toMatchObject({ keepRunning: true, hotkey: "Control+Shift+Space" });
  });
});
