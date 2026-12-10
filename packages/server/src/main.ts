import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startApp, VERSION } from "./app.ts";
import { ConfigError, ensureLocalToken, loadConfig, type ServerConfig } from "./config.ts";
import { createLogger } from "./log.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const builtWeb = path.resolve(here, "../../web/dist");
const env = { ...process.env, CO_WEB_DIR: process.env["CO_WEB_DIR"] ?? (existsSync(builtWeb) ? builtWeb : undefined) };

// Electron's utilityProcess: the desktop shell passes its own per-launch CO_TOKEN and reads our port from here.
const parentPort = (process as NodeJS.Process & { parentPort?: { postMessage(msg: unknown): void } }).parentPort;

let config: ServerConfig;
try {
  config = loadConfig(env, process.cwd());
} catch (err) {
  process.stderr.write(`${err instanceof ConfigError ? err.message : String(err)}\n`);
  process.exit(2);
}
const autoToken = !config.token && config.isLoopback && config.loopbackAuth === "token" && !parentPort;
if (autoToken) config = { ...config, token: await ensureLocalToken(config.dataDir) };

const log = createLogger({ level: config.logLevel, domain: "server" });
process.on("uncaughtException", (err) => {
  log.fatal("uncaught_exception", { err, version: VERSION, node: process.version });
  process.exit(1);
});
process.on("unhandledRejection", (reason) => log.error("unhandled_rejection", { reason }));

const started = Date.now();
const app = await startApp(config, log, process.env);
log.info("server_started", { url: app.url, durationMs: Date.now() - started, auth: config.token ? "token" : "loopback-only", web: Boolean(config.webDir) });

parentPort?.postMessage({ type: "ready", url: app.url });
if (!parentPort) {
  process.stdout.write(`Clockwork Orchestrator is running at ${app.url}\n`);
  if (autoToken) {
    // The fragment never reaches the server or its logs; the UI trades it for an HttpOnly cookie and strips it.
    process.stdout.write(`Sign in once with: ${app.url}/#co_token=${config.token}\n(token kept in ${config.dataDir}; set CO_LOOPBACK_AUTH=off to disable)\n`);
  }
}

let closing = false;
async function shutdown(signal: string): Promise<void> {
  if (closing) return;
  closing = true;
  log.info("server_stopping", { signal });
  const force = setTimeout(() => process.exit(1), 5_000);
  await app.close();
  clearTimeout(force);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
