// Creates "Clockwork Orchestrator" shortcuts on the Desktop and in the Start Menu.
// Run with Electron (it provides shell.writeShortcutLink): npm run shortcut
const path = require("node:path");
const fs = require("node:fs");
const { app, shell } = require("electron");

const APP_USER_MODEL_ID = "Clockwork.Orchestrator"; // keep in sync with apps/desktop/src/main.ts
const repo = path.resolve(__dirname, "..");
const electronExe = process.execPath;
const icon = path.join(repo, "assets", "brand", "dist", "app.ico");
const desktopApp = path.join(repo, "apps", "desktop");

app.whenReady().then(() => {
  const missing = [icon, path.join(desktopApp, "dist", "main.cjs"), path.join(repo, "packages", "web", "dist", "index.html")].filter((p) => !fs.existsSync(p));
  if (missing.length) {
    process.stderr.write(`Build first (npm run build && npm run icons). Missing:\n${missing.join("\n")}\n`);
    app.exit(1);
    return;
  }
  const options = {
    target: electronExe,
    args: `"${desktopApp}"`,
    cwd: repo,
    icon,
    iconIndex: 0,
    description: "Chat with and delegate work to local AI models",
    appUserModelId: APP_USER_MODEL_ID,
  };
  const startMenu = path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs");
  const targets = [path.join(app.getPath("desktop"), "Clockwork Orchestrator.lnk"), path.join(startMenu, "Clockwork Orchestrator.lnk")];
  for (const lnk of targets) {
    const ok = shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? "replace" : "create", options);
    process.stderr.write(`${ok ? "Created" : "FAILED"}: ${lnk}\n`);
  }
  app.exit(0);
});
