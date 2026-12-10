import { randomBytes } from "node:crypto";
import path from "node:path";
import {
  Menu,
  Notification,
  Tray,
  app,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  session,
  shell,
  utilityProcess,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type UtilityProcess,
} from "electron";
import { CHANNELS, NotifyPayload, ThemePayload } from "./ipc.ts";
import { errorFields, openLogFile } from "./log-file.ts";
import { createDeskWindow } from "./window.ts";

const QUICK_OPEN_HOTKEY = "Control+Shift+Space";
const SERVER_START_TIMEOUT_MS = 15_000;

// Packaged: resources sit next to the app; dev: resolve from the repo.
const repoRoot = path.resolve(__dirname, "../../..");
const webDir = app.isPackaged ? path.join(process.resourcesPath, "web") : path.join(repoRoot, "packages/web/dist");
const brandDir = app.isPackaged ? path.join(process.resourcesPath, "brand") : path.join(repoRoot, "assets/brand/dist");

let serverProcess: UtilityProcess | null = null;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let serverUrl = "";
/** Set while the app quits, so killing the server on purpose isn't reported as a crash. */
let quitting = false;

// Must match the shortcut created by scripts/create-shortcut.cjs so Windows groups the window under our icon.
export const APP_USER_MODEL_ID = "Clockwork.Orchestrator";
app.setAppUserModelId(APP_USER_MODEL_ID);

if (!app.requestSingleInstanceLock()) app.quit();

// %APPDATA%/Clockwork Orchestrator/logs/clockwork.log (+ clockwork.1.log). In dev, lines are mirrored to the terminal.
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const log = openLogFile({
  dir: app.getPath("logs"),
  name: "clockwork",
  maxBytes: LOG_MAX_BYTES,
  ...(app.isPackaged ? {} : { mirror: (chunk: string | Uint8Array) => process.stderr.write(chunk) }),
});
log.line("INFO", "desktop_started", { version: app.getVersion(), electron: process.versions.electron, platform: `${process.platform}-${process.arch}`, packaged: app.isPackaged });
process.on("uncaughtExceptionMonitor", (err) => log.line("FATAL", "main_uncaught_exception", { err: errorFields(err) }));
process.on("unhandledRejection", (reason) => log.line("ERROR", "main_unhandled_rejection", { err: errorFields(reason) }));
app.on("render-process-gone", (_e, _wc, d) => log.line("ERROR", "render_process_gone", { reason: d.reason, exitCode: d.exitCode }));
app.on("child-process-gone", (_e, d) => log.line("ERROR", "child_process_gone", { type: d.type, reason: d.reason, exitCode: d.exitCode, ...(d.name ? { name: d.name } : {}) }));

function startServer(token: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, "server.mjs"), [], {
      serviceName: "Clockwork Orchestrator server",
      // Piped into the log file: with "inherit" a packaged GUI app has no console and every server line is lost.
      stdio: "pipe",
      env: {
        ...process.env,
        CO_HOST: "127.0.0.1",
        CO_PORT: "0",
        CO_TOKEN: token,
        CO_DATA_DIR: path.join(app.getPath("userData"), "data"),
        CO_WEB_DIR: webDir,
      },
    });
    serverProcess = child;
    child.stdout?.on("data", log.write);
    child.stderr?.on("data", log.write);
    const timer = setTimeout(() => reject(new Error(`The local server didn't start within ${SERVER_START_TIMEOUT_MS / 1000} s.`)), SERVER_START_TIMEOUT_MS);
    child.on("message", (msg: unknown) => {
      if (msg && typeof msg === "object" && (msg as { type?: unknown }).type === "ready" && typeof (msg as { url?: unknown }).url === "string") {
        clearTimeout(timer);
        resolve((msg as { url: string }).url);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      serverProcess = null;
      log.line(code === 0 || quitting ? "INFO" : "ERROR", "server_process_exited", { code, quitting });
      if (!app.isReady() || serverUrl === "") reject(new Error(`The local server exited (code ${code}). Details: ${log.file}`));
      else if (code !== 0 && !quitting) {
        dialog.showErrorBox("Clockwork Orchestrator", `The local server stopped unexpectedly (code ${code}). Restart the app to continue.\n\nLog: ${log.file}`);
      }
    });
  });
}

/** IPC senders must be our own UI, loaded from the local server. */
function fromOurUi(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  return serverUrl !== "" && url.startsWith(`${serverUrl}/`);
}

function showWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function wireIpc(setTheme: (t: "graphite" | "paper" | "walnut") => void): void {
  ipcMain.on(CHANNELS.setTheme, (event, raw: unknown) => {
    const parsed = ThemePayload.safeParse(raw);
    if (fromOurUi(event) && parsed.success) setTheme(parsed.data);
  });
  ipcMain.on(CHANNELS.notify, (event, raw: unknown) => {
    const parsed = NotifyPayload.safeParse(raw);
    if (!fromOurUi(event) || !parsed.success || mainWindow?.isFocused() || !Notification.isSupported()) return;
    const n = new Notification({ title: parsed.data.title, body: parsed.data.body, silent: false });
    n.on("click", showWindow);
    n.show();
  });
  ipcMain.handle(CHANNELS.pickFolder, async (event) => {
    if (!fromOurUi(event) || !mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, { title: "Choose a workspace folder", properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : (result.filePaths[0] ?? null);
  });
}

/**
 * Links in chat can be model-written, so the URL can carry data out in its query string. https: and mailto: open
 * directly. Plain http: is unencrypted and the usual exfiltration shape, so it opens only after the user sees the
 * full URL and confirms ([SEC-10]).
 */
async function openExternalSafely(win: BrowserWindow, url: string): Promise<void> {
  let protocol: string;
  try {
    protocol = new URL(url).protocol;
  } catch {
    return;
  }
  if (protocol === "https:" || protocol === "mailto:") {
    await shell.openExternal(url);
    return;
  }
  if (protocol !== "http:") return;
  const { response } = await dialog.showMessageBox(win, {
    type: "question",
    buttons: ["Open link", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: "Open an unencrypted link?",
    message: "This link uses http:// (not encrypted).",
    detail: url.length > 600 ? `${url.slice(0, 600)}…` : url,
  });
  if (response === 0) await shell.openExternal(url);
}

function lockDownNavigation(win: BrowserWindow): void {
  const ours = (url: string) => url.startsWith(`${serverUrl}/`);
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternalSafely(win, url).catch(() => undefined);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!ours(url)) event.preventDefault();
  });
  win.webContents.on("will-redirect", (event, url) => {
    if (!ours(url)) event.preventDefault();
  });
  win.webContents.on("will-frame-navigate", (event) => {
    if (!ours(event.url)) event.preventDefault();
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === "clipboard-sanitized-write"));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === "clipboard-sanitized-write");
}

// No <webview> tags anywhere: they would get their own, unhardened webPreferences ([SEC-10]).
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function createTray(): void {
  const icon = nativeImage.createFromPath(path.join(brandDir, "tray-16.png"));
  icon.addRepresentation({ scaleFactor: 2, buffer: nativeImage.createFromPath(path.join(brandDir, "tray-32.png")).toPNG() });
  tray = new Tray(icon);
  tray.setToolTip("Clockwork Orchestrator");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open", click: showWindow },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
  tray.on("click", showWindow);
}

app.on("second-instance", showWindow);

app.whenReady().then(async () => {
  const token = randomBytes(24).toString("base64url");
  try {
    serverUrl = await startServer(token);
  } catch (err) {
    log.line("FATAL", "server_start_failed", { err: errorFields(err) });
    dialog.showErrorBox("Clockwork Orchestrator couldn't start", err instanceof Error ? err.message : String(err));
    app.quit();
    return;
  }
  // The UI authenticates with an HttpOnly cookie, so the token never reaches page scripts.
  await session.defaultSession.cookies.set({ url: serverUrl, name: "co_session", value: token, httpOnly: true, sameSite: "strict" });

  const desk = createDeskWindow(path.join(__dirname, "preload.cjs"), path.join(brandDir, "app.ico"));
  mainWindow = desk.win;
  mainWindow.on("closed", () => (mainWindow = null));
  // Renderer errors (ErrorBoundary, unhandled rejections) otherwise only ever reach DevTools.
  mainWindow.webContents.on("console-message", (details) => {
    if (details.level === "error") log.line("ERROR", "renderer_console_error", { message: details.message.slice(0, 4_000), source: details.sourceId, line: details.lineNumber });
  });
  lockDownNavigation(mainWindow);
  wireIpc(desk.setTheme);
  createTray();
  if (!globalShortcut.register(QUICK_OPEN_HOTKEY, showWindow)) log.line("WARN", "hotkey_unavailable", { hotkey: QUICK_OPEN_HOTKEY });
  await mainWindow.loadURL(`${serverUrl}/`);
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", () => {
  quitting = true;
  globalShortcut.unregisterAll();
  tray?.destroy();
  serverProcess?.kill();
});
