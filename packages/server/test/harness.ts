import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect } from "vitest";
import type { TaskState, TaskView } from "@co/core";
import { startApp, type App, type HostDeps } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createLogger } from "../src/log.ts";
import type { SecretStore } from "../src/secret-store.ts";
import { refusingServer, startFakeServer } from "../../providers/test/fake-server.ts";

/** A stand-in for DPAPI: reversible, and visibly not the plain text, so tests can tell sealed files from plain ones. */
export const testSecretStore: SecretStore = {
  kind: "dpapi",
  seal: async (plain) => `sealed:${Buffer.from(plain, "utf8").toString("base64")}`,
  open: async (sealed) => {
    if (!sealed.startsWith("sealed:")) throw new Error("not sealed by testSecretStore");
    return Buffer.from(sealed.slice(7), "base64").toString("utf8");
  },
};

/**
 * Shared integration harness: a real app over HTTP, a scripted fake Ollama, and no host dependencies
 * (no nvidia-smi, no netstat, no real engine launch, no real ~/.ollama, no Docker) unless a test injects them.
 */

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
export function onCleanup(fn: () => Promise<void> | void): void {
  cleanups.push(fn);
}

export function tempDir(prefix: string): string {
  // native realpath expands Windows 8.3 short names (C:\Users\RUNNER~1), matching what the server resolves.
  const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), prefix)));
  onCleanup(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export type FakeRoute = (req: IncomingMessage, body: string, res: ServerResponse) => void;

/** A fake Ollama: answers version/tags/ps itself and hands /api/chat and /api/pull to the test. */
export function fakeOllama(opts: { models?: { name: string; size?: number }[]; chat?: FakeRoute; pull?: FakeRoute } = {}): FakeRoute {
  const models = opts.models ?? [{ name: "m", size: 1e9 }];
  return (req, body, res) => {
    if (req.url === "/api/version") return void res.end(JSON.stringify({ version: "test" }));
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models }));
    if (req.url === "/api/ps") return void res.end(JSON.stringify({ models: [] }));
    if (req.url === "/api/chat" && opts.chat) return opts.chat(req, body, res);
    if (req.url === "/api/pull" && opts.pull) return opts.pull(req, body, res);
    res.writeHead(404);
    res.end(JSON.stringify({ error: "not scripted" }));
  };
}

export const ndjson = (objs: unknown[]): string => objs.map((o) => JSON.stringify(o)).join("\n") + "\n";

export async function bootApp(opts: { ollama?: FakeRoute; env?: Record<string, string>; host?: HostDeps } = {}): Promise<{ app: App; dataDir: string }> {
  const dataDir = tempDir("co-test-");
  const fake = await startFakeServer(opts.ollama ?? fakeOllama());
  onCleanup(fake.close);
  const deadEngine = await refusingServer();
  onCleanup(deadEngine.close);
  const dead = deadEngine.url;
  const env = {
    CO_PORT: "0",
    CO_DATA_DIR: dataDir,
    CO_OLLAMA_URL: fake.url,
    CO_LLAMACPP_URL: dead,
    CO_LMSTUDIO_URL: dead,
    CO_OPENAI_COMPAT_URL: dead,
    OLLAMA_MODELS: dataDir,
    ...opts.env,
  };
  const host: HostDeps = { gpu: async () => null, listenProbe: async () => [], launchers: {}, spawner: () => undefined, secretStore: testSecretStore, docker: { command: path.join(dataDir, "no-docker-here"), prefix: [] }, notesDir: path.join(dataDir, "Clockwork notes"), ...opts.host };
  const started = await startApp(loadConfig(env, process.cwd()), createLogger({ level: "error", domain: "test", write: () => undefined }), env, host);
  // Closing once is enough, whether the test or the cleanup does it.
  let closing: Promise<void> | undefined;
  const app: App = { ...started, close: () => (closing ??= started.close()) };
  onCleanup(() => app.close());
  return { app, dataDir };
}

export const JSON_HEADERS = { "content-type": "application/json" } as const;

export function postJson(app: App, pathname: string, body?: unknown, init: RequestInit = {}): Promise<Response> {
  return fetch(`${app.url}${pathname}`, { method: "POST", headers: JSON_HEADERS, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...init });
}

export async function getJson<T>(app: App, pathname: string): Promise<T> {
  const res = await fetch(`${app.url}${pathname}`);
  expect(res.ok, `GET ${pathname} -> ${res.status}`).toBe(true);
  return (await res.json()) as T;
}

/** Reads a stream until `predicate` holds. Fails loudly (never hangs) when the stream ends first. */
export async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, predicate: (text: string) => boolean, maxBytes = 1_000_000): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  while (!predicate(text)) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`stream ended before the expected content arrived; got: ${text.slice(0, 300)}`);
    text += decoder.decode(value, { stream: true });
    if (text.length > maxBytes) throw new Error("stream exceeded the read limit without the expected content");
  }
  return text;
}

/** All `data:` frames of a finished SSE response. */
export async function readSse<T>(res: Response): Promise<T[]> {
  const text = await res.text();
  return text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)) as T);
}

/** The first `data:` frame of an endless SSE stream (the current snapshot). */
export async function firstSseFrame<T>(app: App, pathname: string): Promise<T> {
  const res = await fetch(`${app.url}${pathname}`);
  const reader = res.body!.getReader();
  const text = await readUntil(reader, (t) => t.includes("\n\n") && t.includes("data: "));
  await reader.cancel();
  const start = text.indexOf("data: ") + 6;
  return JSON.parse(text.slice(start, text.indexOf("\n\n", start))) as T;
}

export const taskView = (app: App, id: string): Promise<TaskView> => getJson<TaskView>(app, `/api/tasks/${id}`);

/** Waits for a task state; on timeout the failure lists every state it saw. */
export async function waitForTaskState(app: App, id: string, state: TaskState, timeoutMs = 8_000): Promise<TaskView> {
  const seen: string[] = [];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await taskView(app, id);
    if (seen.at(-1) !== v.task.state) seen.push(v.task.state);
    if (v.task.state === state) return v;
    if (["done", "failed", "cancelled"].includes(v.task.state)) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const last = await taskView(app, id);
  throw new Error(`expected task ${state}; saw ${seen.join(" -> ")}${last.task.error ? ` (error: ${last.task.error})` : ""}`);
}

export async function createWorkspace(app: App, dir: string, readOnly = false): Promise<string> {
  const res = await postJson(app, "/api/workspaces", { path: dir, readOnly });
  expect(res.status).toBe(201);
  return ((await res.json()) as { workspace: { id: string } }).workspace.id;
}

export async function startTask(app: App, workspaceId: string, goal = "Create hello.txt"): Promise<string> {
  const res = await postJson(app, "/api/tasks", { goal, workspaceId, provider: "ollama", model: "m" });
  expect(res.status).toBe(201);
  return ((await res.json()) as { task: { id: string } }).task.id;
}
