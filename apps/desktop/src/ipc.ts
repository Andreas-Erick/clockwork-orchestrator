import { z } from "zod";
import { HOTKEYS, Hotkey } from "./background.ts";

/** The only IPC channels the renderer may use; every payload is validated in main. */
export const CHANNELS = {
  setTheme: "co:set-theme",
  notify: "co:notify",
  pickFolder: "co:pick-folder",
  getBackground: "co:get-background",
  setBackground: "co:set-background",
  /** Main to page: a notice about this run was clicked. */
  openTask: "co:open-task",
  /** Main to page: the global shortcut brought the window up. */
  summon: "co:summon",
} as const;

export const ThemePayload = z.enum(["graphite", "paper", "walnut"]);
export const NotifyPayload = z.strictObject({ title: z.string().min(1).max(120), body: z.string().max(400) });
export const BackgroundPatch = z.strictObject({ keepRunning: z.boolean().optional(), startAtSignIn: z.boolean().optional(), hotkey: Hotkey.optional() });

export type BackgroundPatch = z.infer<typeof BackgroundPatch>;

export interface BackgroundSettings {
  readonly keepRunning: boolean;
  readonly startAtSignIn: boolean;
  readonly hotkey: Hotkey;
  /** False when another program already owns the combination. */
  readonly hotkeyWorks: boolean;
  readonly hotkeys: typeof HOTKEYS;
}
