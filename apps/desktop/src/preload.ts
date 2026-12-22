import { contextBridge, ipcRenderer } from "electron";

// Kept in sync with src/ipc.ts (the preload runs sandboxed, so it can't import shared modules).
const CHANNELS = {
  setTheme: "co:set-theme",
  notify: "co:notify",
  pickFolder: "co:pick-folder",
  getBackground: "co:get-background",
  setBackground: "co:set-background",
  openTask: "co:open-task",
  summon: "co:summon",
} as const;

contextBridge.exposeInMainWorld("clockwork", {
  isDesktop: true,
  setTheme: (theme: string) => ipcRenderer.send(CHANNELS.setTheme, theme),
  notify: (title: string, body: string) => ipcRenderer.send(CHANNELS.notify, { title, body }),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CHANNELS.pickFolder),
  getBackground: (): Promise<unknown> => ipcRenderer.invoke(CHANNELS.getBackground),
  setBackground: (patch: unknown): Promise<unknown> => ipcRenderer.invoke(CHANNELS.setBackground, patch),
  onOpenTask: (open: (taskId: string) => void): (() => void) => {
    const listener = (_event: unknown, taskId: string) => open(taskId);
    ipcRenderer.on(CHANNELS.openTask, listener);
    return () => ipcRenderer.removeListener(CHANNELS.openTask, listener);
  },
  onSummon: (summoned: () => void): (() => void) => {
    const listener = () => summoned();
    ipcRenderer.on(CHANNELS.summon, listener);
    return () => ipcRenderer.removeListener(CHANNELS.summon, listener);
  },
});
