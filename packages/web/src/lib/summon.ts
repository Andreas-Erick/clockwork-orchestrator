/** A chat older than this is probably about something else, so the shortcut starts a new one. */
const STALE_AFTER_MS = 60 * 60_000;

/** Whether the global shortcut opens a new chat. Never while a reply is being written or a message is half typed. */
export function startsNewChat(s: { readonly updatedAt: string | null; readonly typed: string; readonly replying: boolean; readonly now: number }): boolean {
  return s.updatedAt !== null && !s.replying && s.typed.trim() === "" && s.now - Date.parse(s.updatedAt) > STALE_AFTER_MS;
}

/** "Control+Shift+Space" as keys on a keyboard: ["Ctrl", "Shift", "Space"]. */
export const hotkeyKeys = (hotkey: string): string[] => hotkey.split("+").map((k) => (k === "Control" ? "Ctrl" : k));
