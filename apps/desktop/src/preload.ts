import { contextBridge, ipcRenderer } from "electron";

// Kept in sync with src/ipc.ts (the preload runs sandboxed, so it can't import shared modules).
const CHANNELS = { setTheme: "co:set-theme", notify: "co:notify", pickFolder: "co:pick-folder" } as const;

contextBridge.exposeInMainWorld("clockwork", {
  isDesktop: true,
  setTheme: (theme: string) => ipcRenderer.send(CHANNELS.setTheme, theme),
  notify: (title: string, body: string) => ipcRenderer.send(CHANNELS.notify, { title, body }),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke(CHANNELS.pickFolder),
});
