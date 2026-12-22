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
import { BackgroundStatus, NoticeMessage, type TaskId } from "@co/core";
import { HOTKEYS, loadSettings, mayReload, onWindowClose, runningInWords, saveSettings, trayTooltip, type DesktopSettings } from "./background.ts";
import { BackgroundPatch, CHANNELS, NotifyPayload, ThemePayload, type BackgroundSettings } from "./ipc.ts";
import { errorFields, openLogFile } from "./log-file.ts";
import { createDeskWindow } from "./window.ts";

/** Start-at-sign-in passes this, so the window doesn't open on every sign-in. */
const HIDDEN_FLAG = "--hidden";
/** How often the tray tooltip is refreshed, and how long the server gets to say whether work is going on. */
const STATUS_EVERY_MS = 60_000;
const STATUS_TIMEOUT_MS = 2_000;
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
/** Windows is signing out or shutting down: never hold that up with a question. */
let sessionEnding = false;
/** Another program can still cancel the shutdown. Windows then says nothing, so the questions come back after a while. */
const SESSION_END_MS = 60_000;
/** Clockwork was opened while a hidden start was still on its way: the window shows as soon as it exists. */
let openWhenReady = false;
/** A close or quit question is on screen. */
let asking = false;
let sessionToken = "";
let hotkeyWorks = false;

// Must match the shortcut created by scripts/create-shortcut.cjs so Windows groups the window under our icon.
export const APP_USER_MODEL_ID = "Clockwork.Orchestrator";
app.setAppUserModelId(APP_USER_MODEL_ID);

// Starting Clockwork while it already runs (also hidden in the tray) brings that window up instead: see "second-instance".
const onlyCopy = app.requestSingleInstanceLock();
if (!onlyCopy) app.quit();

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

const settingsFile = path.join(app.getPath("userData"), "desktop-settings.json");
let settings: DesktopSettings = loadSettings(settingsFile);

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
        return;
      }
      const notice = NoticeMessage.safeParse(msg);
      if (notice.success) showNotice(notice.data.title, notice.data.body, () => openTask(notice.data.taskId));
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
  if (!mainWindow) {
    openWhenReady = true;
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/** Shown only while the window isn't in front: otherwise the page itself says it. */
function showNotice(title: string, body: string, onClick: () => void): void {
  if (mainWindow?.isFocused() || !Notification.isSupported()) return;
  const n = new Notification({ title, body, silent: false });
  n.on("click", onClick);
  n.show();
}

function openTask(taskId: TaskId): void {
  showWindow();
  mainWindow?.webContents.send(CHANNELS.openTask, taskId);
}

/** The global shortcut: brings the window up ready to type, or puts it away when it is already in front. */
function summon(): void {
  if (mainWindow?.isVisible() && mainWindow.isFocused()) return mainWindow.minimize();
  showWindow();
  mainWindow?.webContents.send(CHANNELS.summon);
}

async function backgroundStatus(): Promise<BackgroundStatus | null> {
  try {
    const res = await fetch(`${serverUrl}/api/background`, { headers: { cookie: `co_session=${sessionToken}` }, signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return BackgroundStatus.parse(await res.json());
  } catch (err) {
    log.line("WARN", "background_status_failed", { err: errorFields(err) });
    return null;
  }
}

function quitNow(): void {
  quitting = true;
  app.quit();
}

async function confirmQuit(goals: readonly string[]): Promise<void> {
  if (goals.length > 0) {
    const question = {
      type: "question" as const,
      buttons: ["Quit anyway", "Keep it running"],
      defaultId: 1,
      cancelId: 1,
      title: "Clockwork Orchestrator",
      message: runningInWords(goals),
      detail: "Quitting stops it. Email changes it has prepared are kept for your review.",
    };
    const { response } = await (mainWindow?.isVisible() ? dialog.showMessageBox(mainWindow, question) : dialog.showMessageBox(question));
    if (response !== 0) return;
  }
  quitNow();
}

/** Runs one close or quit question at a time; a second click while it is open does nothing. */
async function ask(question: () => Promise<void>): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    await question();
  } finally {
    asking = false;
  }
}

const requestQuit = () => ask(async () => confirmQuit((await backgroundStatus())?.activeGoals ?? []));

const requestClose = (win: BrowserWindow) =>
  ask(async () => {
    const status = await backgroundStatus();
    const action = onWindowClose(status, settings);
    if (action === "quit") return quitNow();
    if (action === "confirm_quit") return confirmQuit(status?.activeGoals ?? []);
    if (action === "explain") {
      const { response } = await dialog.showMessageBox(win, {
        type: "info",
        buttons: ["Keep it running", "Quit"],
        defaultId: 0,
        cancelId: 0,
        title: "Clockwork Orchestrator",
        message: "Keep Clockwork running with the window closed?",
        detail:
          "Your scheduled tasks only start while it runs. It stays next to the clock on the taskbar: click the icon to open the window, right-click it to quit.\n\nYou can change this later in Tasks, under Repeat on a schedule.",
      });
      updateSettings({ explained: true, keepRunning: response === 0 });
      if (response !== 0) return confirmQuit(status?.activeGoals ?? []);
    }
    win.hide();
  });

function updateSettings(patch: Partial<DesktopSettings>): void {
  settings = { ...settings, ...patch };
  try {
    saveSettings(settingsFile, settings);
  } catch (err) {
    log.line("WARN", "settings_not_saved", { err: errorFields(err) });
  }
}

function registerHotkey(): void {
  globalShortcut.unregisterAll();
  hotkeyWorks = globalShortcut.register(settings.hotkey, summon);
  if (!hotkeyWorks) log.line("WARN", "hotkey_unavailable", { hotkey: settings.hotkey });
}

// Electron quotes the path and each argument itself. In development the app is a folder passed to electron.exe.
const loginItem = { path: process.execPath, args: app.isPackaged ? [HIDDEN_FLAG] : [app.getAppPath(), HIDDEN_FLAG] };

function backgroundSettings(): BackgroundSettings {
  const login = app.getLoginItemSettings(loginItem);
  return {
    keepRunning: settings.keepRunning,
    // The second one is false when the user switched it off in Task Manager.
    startAtSignIn: login.openAtLogin && login.executableWillLaunchAtLogin,
    hotkey: settings.hotkey,
    hotkeyWorks,
    hotkeys: HOTKEYS,
  };
}

function changeBackground(patch: BackgroundPatch): BackgroundSettings {
  // A choice made here is as good as answering the question on the first close.
  if (patch.keepRunning !== undefined) updateSettings({ keepRunning: patch.keepRunning, explained: true });
  if (patch.startAtSignIn !== undefined) app.setLoginItemSettings({ ...loginItem, openAtLogin: patch.startAtSignIn });
  if (patch.hotkey !== undefined) {
    updateSettings({ hotkey: patch.hotkey });
    registerHotkey();
  }
  updateTrayMenu();
  return backgroundSettings();
}

function wireIpc(setTheme: (t: "graphite" | "paper" | "walnut") => void): void {
  ipcMain.on(CHANNELS.setTheme, (event, raw: unknown) => {
    const parsed = ThemePayload.safeParse(raw);
    if (fromOurUi(event) && parsed.success) setTheme(parsed.data);
  });
  ipcMain.on(CHANNELS.notify, (event, raw: unknown) => {
    const parsed = NotifyPayload.safeParse(raw);
    if (fromOurUi(event) && parsed.success) showNotice(parsed.data.title, parsed.data.body, showWindow);
  });
  ipcMain.handle(CHANNELS.getBackground, (event) => (fromOurUi(event) ? backgroundSettings() : null));
  ipcMain.handle(CHANNELS.setBackground, (event, raw: unknown) => {
    const parsed = BackgroundPatch.safeParse(raw);
    return fromOurUi(event) && parsed.success ? changeBackground(parsed.data) : null;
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

function updateTrayMenu(): void {
  const now = backgroundSettings();
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: `Open\t${now.hotkeyWorks ? now.hotkey.replace("Control", "Ctrl") : ""}`, click: showWindow },
      { type: "separator" },
      { label: "Keep running when the window is closed", type: "checkbox", checked: now.keepRunning, click: () => changeBackground({ keepRunning: !now.keepRunning }) },
      { label: "Start when I sign in to Windows", type: "checkbox", checked: now.startAtSignIn, click: () => changeBackground({ startAtSignIn: !now.startAtSignIn }) },
      { type: "separator" },
      { label: "Quit", click: () => void requestQuit() },
    ]),
  );
}

async function updateTooltip(): Promise<void> {
  tray?.setToolTip(trayTooltip(await backgroundStatus(), new Date()));
}

function createTray(): void {
  const icon = nativeImage.createFromPath(path.join(brandDir, "tray-16.png"));
  icon.addRepresentation({ scaleFactor: 2, buffer: nativeImage.createFromPath(path.join(brandDir, "tray-32.png")).toPNG() });
  tray = new Tray(icon);
  tray.setToolTip("Clockwork Orchestrator");
  updateTrayMenu();
  tray.on("click", showWindow);
  void updateTooltip();
  setInterval(() => void updateTooltip(), STATUS_EVERY_MS);
}

app.on("second-instance", showWindow);

app.whenReady().then(async () => {
  if (!onlyCopy) return; // quitting: "ready" can still arrive first
  const token = randomBytes(24).toString("base64url");
  sessionToken = token;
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

  const desk = createDeskWindow(path.join(__dirname, "preload.cjs"), path.join(brandDir, "app.ico"), process.argv.includes(HIDDEN_FLAG) && !openWhenReady);
  mainWindow = desk.win;
  mainWindow.on("closed", () => (mainWindow = null));
  let sessionTimer: NodeJS.Timeout | undefined;
  mainWindow.on("query-session-end", () => {
    sessionEnding = true;
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(() => (sessionEnding = false), SESSION_END_MS);
  });
  mainWindow.on("session-end", () => {
    clearTimeout(sessionTimer);
    sessionEnding = true;
  });
  const reloads: number[] = [];
  mainWindow.webContents.on("render-process-gone", (_e, details) => {
    // Otherwise the window stays blank, also after it is closed to the tray and opened again.
    if (quitting || details.reason === "clean-exit" || !mayReload(reloads, Date.now())) return;
    reloads.push(Date.now());
    desk.win.webContents.reload();
  });
  mainWindow.on("close", (event) => {
    if (quitting || sessionEnding) return;
    event.preventDefault();
    void requestClose(desk.win);
  });
  // Renderer errors (ErrorBoundary, unhandled rejections) otherwise only ever reach DevTools.
  mainWindow.webContents.on("console-message", (details) => {
    if (details.level === "error") log.line("ERROR", "renderer_console_error", { message: details.message.slice(0, 4_000), source: details.sourceId, line: details.lineNumber });
  });
  lockDownNavigation(mainWindow);
  wireIpc(desk.setTheme);
  registerHotkey();
  createTray();
  await mainWindow.loadURL(`${serverUrl}/`);
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", (event) => {
  // Without a window there is nothing to ask about: the start failed, or another copy already runs.
  if (quitting || sessionEnding || !mainWindow) return;
  event.preventDefault();
  void requestQuit();
});
app.on("will-quit", () => {
  quitting = true;
  globalShortcut.unregisterAll();
  tray?.destroy();
  serverProcess?.kill();
});
