import { z } from "zod";

/** The only IPC channels the renderer may use; every payload is validated in main. */
export const CHANNELS = {
  setTheme: "co:set-theme",
  notify: "co:notify",
  pickFolder: "co:pick-folder",
} as const;

export const ThemePayload = z.enum(["graphite", "paper", "walnut"]);
export const NotifyPayload = z.strictObject({ title: z.string().min(1).max(120), body: z.string().max(400) });
