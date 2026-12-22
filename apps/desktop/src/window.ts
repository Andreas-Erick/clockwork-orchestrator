import { BrowserWindow, app, screen } from "electron";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const PALETTE_CHROME = {
  graphite: { canvas: "#0e1415", symbol: "#a0acaf" },
  paper: { canvas: "#ece9e4", symbol: "#575d65" },
  walnut: { canvas: "#171310", symbol: "#b3aba1" },
} as const;
export type ThemeId = keyof typeof PALETTE_CHROME;

const Bounds = z.object({ x: z.number().int(), y: z.number().int(), width: z.number().int().min(640), height: z.number().int().min(480) });
const WindowState = z.object({ schemaVersion: z.literal(1), bounds: Bounds, maximized: z.boolean(), theme: z.enum(["graphite", "paper", "walnut"]) });
type WindowState = z.infer<typeof WindowState>;

const stateFile = () => path.join(app.getPath("userData"), "window-state.json");

export function loadWindowState(): WindowState | null {
  try {
    const parsed = WindowState.safeParse(JSON.parse(readFileSync(stateFile(), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function saveWindowState(state: WindowState): void {
  const tmp = `${stateFile()}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, stateFile());
}

/** Keeps the window on a connected display (a monitor may have been unplugged since last run). */
function clampToDisplays(saved: z.infer<typeof Bounds> | undefined) {
  const fallback = { width: 1340, height: 860 };
  if (!saved) return fallback;
  const visible = screen.getAllDisplays().some(({ workArea: a }) => saved.x < a.x + a.width - 64 && saved.x + saved.width > a.x + 64 && saved.y >= a.y - 8 && saved.y < a.y + a.height - 64);
  return visible ? saved : fallback;
}

/** `hidden`: started with Windows, so the window waits in the background until the user opens it. */
export function createDeskWindow(preload: string, icon: string, hidden: boolean): { win: BrowserWindow; theme: () => ThemeId; setTheme: (t: ThemeId) => void } {
  const saved = loadWindowState();
  let theme: ThemeId = saved?.theme ?? "graphite";
  const chrome = PALETTE_CHROME[theme];
  const win = new BrowserWindow({
    ...clampToDisplays(saved?.bounds),
    minWidth: 640,
    minHeight: 480,
    show: false,
    icon,
    title: "Clockwork Orchestrator",
    backgroundColor: chrome.canvas,
    titleBarStyle: "hidden",
    titleBarOverlay: { color: chrome.canvas, symbolColor: chrome.symbol, height: 38 },
    webPreferences: { preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: true },
  });
  // maximize() also shows the window, so a hidden start keeps it for the first time the window is opened.
  let maximizeLater = hidden && saved?.maximized === true;
  if (hidden) {
    win.once("show", () => {
      if (maximizeLater) win.maximize();
      maximizeLater = false;
    });
  } else {
    if (saved?.maximized) win.maximize();
    win.once("ready-to-show", () => win.show());
  }

  let saveTimer: NodeJS.Timeout | undefined;
  const persist = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (win.isDestroyed()) return;
      saveWindowState({ schemaVersion: 1, bounds: win.getNormalBounds(), maximized: win.isMaximized() || maximizeLater, theme });
    }, 400);
  };
  win.on("move", persist);
  win.on("resize", persist);
  win.on("close", () => {
    clearTimeout(saveTimer);
    saveWindowState({ schemaVersion: 1, bounds: win.getNormalBounds(), maximized: win.isMaximized() || maximizeLater, theme });
  });

  return {
    win,
    theme: () => theme,
    setTheme(next) {
      theme = next;
      const c = PALETTE_CHROME[next];
      win.setBackgroundColor(c.canvas);
      win.setTitleBarOverlay({ color: c.canvas, symbolColor: c.symbol, height: 38 });
      persist();
    },
  };
}
