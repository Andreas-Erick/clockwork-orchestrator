import type { ThemeId } from "./state/prefs.ts";

/** Kept in sync with apps/desktop/src/ipc.ts. */
export interface BackgroundSettings {
  readonly keepRunning: boolean;
  readonly startAtSignIn: boolean;
  readonly hotkey: string;
  /** False when another program already owns the combination. */
  readonly hotkeyWorks: boolean;
  readonly hotkeys: readonly string[];
}

/** Narrow API exposed by the Electron preload script. Absent in the browser. */
export interface DesktopBridge {
  readonly isDesktop: true;
  setTheme(theme: ThemeId): void;
  notify(title: string, body: string): void;
  /** Opens the native folder picker; resolves to the chosen path or null. */
  pickFolder(): Promise<string | null>;
  getBackground(): Promise<BackgroundSettings | null>;
  setBackground(patch: Partial<Pick<BackgroundSettings, "keepRunning" | "startAtSignIn" | "hotkey">>): Promise<BackgroundSettings | null>;
  /** A notice about this task was clicked. Returns the unsubscribe function. */
  onOpenTask(open: (taskId: string) => void): () => void;
  /** The global shortcut brought the window up. Returns the unsubscribe function. */
  onSummon(summoned: () => void): () => void;
}

declare global {
  interface Window {
    clockwork?: DesktopBridge;
  }
}

export const desktop: DesktopBridge | undefined = typeof window !== "undefined" ? window.clockwork : undefined;
