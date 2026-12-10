import type { ThemeId } from "./state/prefs.ts";

/** Narrow API exposed by the Electron preload script. Absent in the browser. */
export interface DesktopBridge {
  readonly isDesktop: true;
  setTheme(theme: ThemeId): void;
  notify(title: string, body: string): void;
  /** Opens the native folder picker; resolves to the chosen path or null. */
  pickFolder(): Promise<string | null>;
}

declare global {
  interface Window {
    clockwork?: DesktopBridge;
  }
}

export const desktop: DesktopBridge | undefined = typeof window !== "undefined" ? window.clockwork : undefined;
