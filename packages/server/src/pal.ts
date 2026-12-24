import { spawn } from "node:child_process";
import vm from "node:vm";
import { z } from "zod";
import type { PalCallSummary, ToolSpec } from "@co/core";

/**
 * Air-gapped Program-Aided Language Model (PAL) execution & deterministic code verification ([MI] p.14; [MS] p.3 Tier 0).
 * - Zero filesystem, network, process, or environment access.
 * - Runs in Node 24 without Python or Docker.
 * - Hard wall-clock termination + V8 heap ceiling so runaway loops cannot stall the server.
 */

const DEFAULT_JS_TIMEOUT_MS = 1_500;
const MAX_OUTPUT_LEN = 4_000;

export const ComputeJsInput = z.strictObject({
  code: z
    .string()
    .min(1)
    .max(12_000)
    .describe("Pure JavaScript expression or script. Return the final value or call console.log(). No filesystem or network access."),
});

export const ComputeSqlInput = z.strictObject({
  query: z.string().min(1).max(8_000).describe("SQLite SELECT or WITH query to run in an isolated in-memory database."),
  csvName: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,40}$/).optional().describe("Optional table name for csvData (default: 'data')."),
  csvData: z.string().max(100_000).optional().describe("Optional CSV text (first row headers) to load before running the query."),
  jsonRows: z.array(z.record(z.string(), z.unknown())).max(2_000).optional().describe("Optional array of row objects to load into table 'rows'."),
});

function toToolSpec(name: string, description: string, schema: z.ZodType): ToolSpec {
  const parameters = z.toJSONSchema(schema) as Record<string, unknown>;
  delete parameters["$schema"];
  return { name, description, parameters };
}

export const PAL_TOOLS: readonly ToolSpec[] = [
  toToolSpec(
    "compute_js",
    "Run deterministic JavaScript math, date calculations, array/table aggregations, JSON transforms, or regex tests in an air-gapped sandbox. Always prefer this over mental arithmetic.",
    ComputeJsInput,
  ),
  toToolSpec(
    "compute_sql",
    "Run deterministic SQLite aggregations, joins, filtering, and statistics over inline CSV or JSON rows in an isolated in-memory database.",
    ComputeSqlInput,
  ),
];

/**
 * Script run in a separate, short-lived process for every compute_js / compute_sql call ([SEC-01..03]).
 * Containment layers, outermost first:
 *  1. A child process: the parent hard-kills it on a wall-clock deadline, so neither a runaway loop nor a
 *     long SQLite query can block the server's event loop.
 *  2. Node's permission model (`--permission` with no grants): no filesystem, child_process, worker or addon access
 *     even if code escapes the inner context. The env is empty, so there are no secrets to read.
 *  3. A fresh V8 context (`DONT_CONTEXTIFY`) with its own intrinsics and string code generation disabled.
 *     No host object or function is ever placed in it, so `X.constructor.constructor` cannot reach the
 *     child realm's `Function`. console is defined inside the context and results leave it only as strings.
 *  4. SQLite runs with an action allowlist (setAuthorizer). It denies ATTACH, which also covers VACUUM INTO,
 *     PRAGMA, triggers, virtual tables and load_extension. It also runs with defensive mode and a 16 MB page cap.
 *  5. Network lockdown (SANDBOX_NET_LOCKDOWN). Node 24's permission model doesn't cover sockets, so before any job
 *     runs, the child replaces every outbound entry point (net/tls/dgram/http/https/dns, fetch, WebSocket) with a thrower.
 *     It does this with non-writable, non-configurable properties, so even code that escapes layer 3 has no network.
 *     On a Node with --allow-net support, the permission model denies sockets as well.
 * Uses no template literals, so the whole script can sit inside String.raw.
 */
export const SANDBOX_NET_LOCKDOWN = String.raw`
(() => {
  const deny = () => { throw new Error("Network access is disabled in the PAL sandbox."); };
  const lock = (obj, key, value) => Object.defineProperty(obj, key, { value, writable: false, configurable: false });
  const targets = [
    ["node:net", ["connect", "createConnection", "createServer"]],
    ["node:tls", ["connect", "createServer"]],
    ["node:dgram", ["createSocket"]],
    ["node:http", ["request", "get", "createServer"]],
    ["node:https", ["request", "get", "createServer"]],
    ["node:http2", ["connect", "createServer", "createSecureServer"]],
    ["node:dns", ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]],
  ];
  for (const [id, keys] of targets) {
    const mod = require(id);
    for (const key of keys) lock(mod, key, deny);
  }
  lock(require("node:dns"), "promises", Object.freeze({ lookup: deny, resolve: deny }));
  lock(require("node:net").Socket.prototype, "connect", deny);
  for (const name of ["fetch", "WebSocket", "EventSource", "XMLHttpRequest"]) lock(globalThis, name, undefined);
})();
`;

const SANDBOX_SCRIPT = `"use strict";
${SANDBOX_NET_LOCKDOWN}` + String.raw`
const vm = require("node:vm");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { input += d; if (input.length > 4000000) process.exit(3); });
process.stdin.on("end", () => {
  let out;
  try {
    const job = JSON.parse(input);
    out = job.kind === "js" ? runJs(job) : job.kind === "sql" ? runSql(job) : { ok: false, output: "Unknown sandbox job." };
  } catch (err) {
    out = { ok: false, output: "Sandbox error: " + String(err && err.message ? err.message : err) };
  }
  process.stdout.write(JSON.stringify(out));
});

const PRELUDE = "(() => {" +
  "const logs = [];" +
  "const fmt = (v) => { if (typeof v === 'bigint') return v.toString() + 'n'; if (typeof v === 'string') return v; try { const s = JSON.stringify(v); return s === undefined ? String(v) : s; } catch { return String(v); } };" +
  "const log = (...a) => { if (logs.length < 100) logs.push(a.map(fmt).join(' ')); };" +
  "globalThis.console = Object.freeze({ log, info: log, warn: log, error: log });" +
  "Object.defineProperty(globalThis, '__coFinish', { value: (r) => { const p = logs.slice(); if (r !== undefined) p.push(fmt(r)); return String(p.join('\\n') || '(undefined)'); } });" +
  "})();";

function runJs(job) {
  const ctx = vm.createContext(vm.constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(PRELUDE, ctx);
  const code = String(job.code || "");
  const opts = { timeout: job.timeoutMs };
  try {
    let result;
    if (/\breturn\b/.test(code)) {
      try {
        result = vm.runInContext("(function(){\n" + code + "\n})()", ctx, opts);
      } catch (err) {
        if (err && err.name === "SyntaxError") result = vm.runInContext(code, ctx, opts);
        else throw err;
      }
    } else {
      result = vm.runInContext(code, ctx, opts);
    }
    const text = vm.runInContext("__coFinish", ctx)(result);
    return { ok: true, output: typeof text === "string" ? text : "(unprintable result)" };
  } catch (err) {
    return { ok: false, output: "Runtime error: " + String(err && err.message ? err.message : err) };
  }
}

function runSql(job) {
  const { DatabaseSync, constants: C } = require("node:sqlite");
  const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const ALLOWED = new Set([
    C.SQLITE_CREATE_INDEX, C.SQLITE_CREATE_TABLE, C.SQLITE_CREATE_TEMP_INDEX, C.SQLITE_CREATE_TEMP_TABLE,
    C.SQLITE_CREATE_TEMP_VIEW, C.SQLITE_CREATE_VIEW, C.SQLITE_DELETE, C.SQLITE_DROP_INDEX, C.SQLITE_DROP_TABLE,
    C.SQLITE_DROP_TEMP_INDEX, C.SQLITE_DROP_TEMP_TABLE, C.SQLITE_DROP_TEMP_VIEW, C.SQLITE_DROP_VIEW, C.SQLITE_INSERT,
    C.SQLITE_READ, C.SQLITE_SELECT, C.SQLITE_TRANSACTION, C.SQLITE_UPDATE, C.SQLITE_ALTER_TABLE, C.SQLITE_FUNCTION,
    C.SQLITE_SAVEPOINT, C.SQLITE_RECURSIVE,
  ]);
  const BLOCKED_FUNCTIONS = /^(load_extension|readfile|writefile|edit|fts3_tokenizer)$/i;
  const db = new DatabaseSync(":memory:", { allowExtension: false, defensive: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA max_page_count = 4096; PRAGMA hard_heap_limit = 67108864;");
    for (const t of job.tables || []) {
      if (!IDENT.test(t.name) || !t.columns.every((c) => IDENT.test(c))) throw new Error("invalid table or column name");
      db.exec('CREATE TABLE "' + t.name + '" (' + t.columns.map((c) => '"' + c + '" NUMERIC').join(", ") + ")");
      const ins = db.prepare('INSERT INTO "' + t.name + '" VALUES (' + t.columns.map(() => "?").join(", ") + ")");
      for (const r of t.rows) ins.run(...r);
    }
    db.setAuthorizer((action, _a1, a2) => {
      if (!ALLOWED.has(action)) return C.SQLITE_DENY;
      if (action === C.SQLITE_FUNCTION && BLOCKED_FUNCTIONS.test(String(a2 || ""))) return C.SQLITE_DENY;
      return C.SQLITE_OK;
    });
    const statements = String(job.query).split(";").map((s) => s.trim()).filter(Boolean);
    if (statements.length === 0) return { ok: false, output: "Error: empty SQL query." };
    for (const s of statements.slice(0, -1)) db.exec(s);
    const last = statements[statements.length - 1];
    if (/^(?:SELECT|WITH|VALUES)\b/i.test(last)) {
      const rows = [];
      let total = 0;
      for (const row of db.prepare(last).iterate()) {
        if (rows.length < 100) rows.push(row);
        if (++total >= 1000000) break;
      }
      return { ok: true, rows, total };
    }
    db.exec(last);
    return { ok: true, output: "Statement executed." };
  } catch (err) {
    return { ok: false, output: "SQL error: " + String(err && err.message ? err.message : err) };
  } finally {
    db.close();
  }
}
`;

const SQL_TIMEOUT_MS = 3_000;
/** Process start-up allowance on top of each run's own budget (Electron-as-Node starts slower than node.exe). */
const SANDBOX_STARTUP_GRACE_MS = 2_000;
const MAX_SANDBOX_STDOUT = 1_000_000;

const SandboxReply = z.object({
  ok: z.boolean(),
  output: z.string().optional(),
  rows: z.array(z.unknown()).optional(),
  total: z.number().optional(),
});
type SandboxReply = z.infer<typeof SandboxReply>;

type SandboxJob =
  | { kind: "js"; code: string; timeoutMs: number }
  | { kind: "sql"; query: string; tables: { name: string; columns: string[]; rows: (string | number | null)[][] }[] };

/** Same binary as the server (node.exe, or Electron run as Node), with the permission model on and no grants. */
export function sandboxCommand(): { file: string; args: string[]; env: NodeJS.ProcessEnv } {
  const env: NodeJS.ProcessEnv = {};
  if (process.env["SystemRoot"]) env["SystemRoot"] = process.env["SystemRoot"];
  if (process.versions["electron"]) env["ELECTRON_RUN_AS_NODE"] = "1";
  return {
    file: process.execPath,
    args: ["--permission", "--max-old-space-size=64", "--disallow-code-generation-from-strings", "-e", SANDBOX_SCRIPT],
    env,
  };
}

function runSandboxed(job: SandboxJob, hardTimeoutMs: number, signal: AbortSignal): Promise<SandboxReply> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve({ ok: false, output: "Execution cancelled" });
    const { file, args, env } = sandboxCommand();
    const child = spawn(file, args, { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: false });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (reply: SandboxReply) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      if (child.exitCode === null) child.kill();
      resolve(reply);
    };
    const onAbort = () => finish({ ok: false, output: "Execution cancelled" });
    const timer = setTimeout(() => finish({ ok: false, output: `Timed out after ${hardTimeoutMs} ms` }), hardTimeoutMs);
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      stdout += d;
      if (stdout.length > MAX_SANDBOX_STDOUT) finish({ ok: false, output: "Sandbox output exceeded 1 MB." });
    });
    child.stderr.on("data", (d: string) => {
      if (stderr.length < 4_000) stderr += d;
    });
    child.on("error", (err) => finish({ ok: false, output: `Sandbox error: ${err.message}` }));
    child.on("close", (code) => {
      let parsed: SandboxReply | null = null;
      try {
        const r = SandboxReply.safeParse(JSON.parse(stdout));
        if (r.success) parsed = r.data;
      } catch {
        // fall through to the exit-code message
      }
      const memory = /heap|memory/i.test(stderr) ? " (memory limit reached)" : "";
      finish(parsed ?? { ok: false, output: `Sandbox exited with code ${code}${memory}` });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(JSON.stringify(job));
  });
}

function clip(text: string): string {
  return text.length <= MAX_OUTPUT_LEN ? text : `${text.slice(0, MAX_OUTPUT_LEN)}… [truncated]`;
}

export async function runPalJs(
  code: string,
  signal: AbortSignal,
  timeoutMs = DEFAULT_JS_TIMEOUT_MS,
): Promise<{ ok: boolean; output: string; durationMs: number }> {
  const started = Date.now();
  const reply = await runSandboxed({ kind: "js", code, timeoutMs }, timeoutMs + SANDBOX_STARTUP_GRACE_MS, signal);
  return { ok: reply.ok, output: clip(reply.output ?? ""), durationMs: Date.now() - started };
}

/**
 * Safe, unique SQL column names. SQLite compares column names case-insensitively, so "Name" and "name" (or
 * "Q1 %" and "Q1 #", which both sanitize to "Q1__") would make CREATE TABLE fail; later duplicates get _2, _3, ….
 */
export function uniqueColumnNames(raw: readonly string[], fallback = "col"): string[] {
  const used = new Set<string>();
  return raw.map((name, idx) => {
    const base = name.replace(/[^a-zA-Z0-9_]/g, "_").replace(/^(\d)/, "_$1") || `${fallback}_${idx + 1}`;
    let candidate = base;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base}_${n}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

/**
 * RFC 4180-style CSV: quotes may contain commas, doubled quotes and line breaks. Splitting on newlines first
 * would cut a quoted multi-line cell into two rows and shift every column after it.
 */
export function parseCsvLines(csv: string): { headers: string[]; rows: string[][] } {
  const records: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQuotes = false;
  const endCell = () => {
    row.push(cur.trim());
    cur = "";
  };
  const endRow = () => {
    endCell();
    if (row.some((c) => c.length > 0)) records.push(row);
    row = [];
  };
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i]!;
    if (inQuotes) {
      if (ch === '"' && csv[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      endCell();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      endRow();
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) endRow();
  if (records.length === 0) return { headers: [], rows: [] };
  return { headers: uniqueColumnNames(records[0]!), rows: records.slice(1) };
}

function coerceSqlValue(v: unknown): string | number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n)) return n;
    }
    return trimmed;
  }
  return JSON.stringify(v);
}

/** Friendly early rejection; the SQLite authorizer inside the sandbox is the actual enforcement. */
const FORBIDDEN_SQL = /\b(?:ATTACH|DETACH|VACUUM|PRAGMA|LOAD_EXTENSION)\b/i;

export async function runPalSql(
  input: z.infer<typeof ComputeSqlInput>,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ ok: boolean; output: string; durationMs: number }> {
  const started = Date.now();
  if (FORBIDDEN_SQL.test(input.query)) {
    return { ok: false, output: "Error: ATTACH, VACUUM, PRAGMA and extension statements are disabled in the isolated SQL sandbox.", durationMs: 0 };
  }
  const tables: { name: string; columns: string[]; rows: (string | number | null)[][] }[] = [];
  if (input.csvData) {
    const { headers, rows } = parseCsvLines(input.csvData);
    if (headers.length > 0) {
      tables.push({
        name: input.csvName ?? "data",
        columns: headers,
        rows: rows.slice(0, 5_000).map((r) => headers.map((_, idx) => coerceSqlValue(r[idx] ?? null))),
      });
    }
  }
  if (input.jsonRows && input.jsonRows.length > 0) {
    // Column name (a safe SQL identifier) -> the original JSON key it came from.
    // One column per distinct JSON key ("a b" and "a_b" stay separate: a_b, a_b_2).
    const keys: string[] = [];
    const seenKeys = new Set<string>();
    for (const row of input.jsonRows) for (const k of Object.keys(row)) if (!seenKeys.has(k)) (seenKeys.add(k), keys.push(k));
    const keyFor = new Map<string, string>(uniqueColumnNames(keys).map((col, i) => [col, keys[i]!] as const));
    const cols = [...keyFor.keys()];
    if (cols.length > 0) {
      tables.push({ name: "rows", columns: cols, rows: input.jsonRows.map((row) => cols.map((c) => coerceSqlValue(row[keyFor.get(c)!]))) });
    }
  }
  const reply = await runSandboxed({ kind: "sql", query: input.query, tables }, SQL_TIMEOUT_MS + SANDBOX_STARTUP_GRACE_MS, signal);
  const durationMs = Date.now() - started;
  if (reply.ok && reply.rows) {
    const total = reply.total ?? reply.rows.length;
    return {
      ok: true,
      output: clip(JSON.stringify(reply.rows, null, 2) + (total > 100 ? `\n… (${total} total rows)` : "")),
      durationMs,
    };
  }
  return { ok: reply.ok, output: clip(reply.output ?? ""), durationMs };
}

export async function executePalCall(
  name: string,
  rawArgs: Record<string, unknown>,
  signal: AbortSignal,
): Promise<{ summary: PalCallSummary | null; toolResultText: string }> {
  if (name === "compute_js") {
    const parsed = ComputeJsInput.safeParse(rawArgs);
    if (!parsed.success) {
      return { summary: null, toolResultText: `Invalid compute_js arguments: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
    }
    const res = await runPalJs(parsed.data.code, signal);
    return {
      summary: { tool: "compute_js", code: parsed.data.code, output: res.output, durationMs: res.durationMs },
      toolResultText: res.output,
    };
  }
  if (name === "compute_sql") {
    const parsed = ComputeSqlInput.safeParse(rawArgs);
    if (!parsed.success) {
      return { summary: null, toolResultText: `Invalid compute_sql arguments: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
    }
    const res = await runPalSql(parsed.data, signal);
    return {
      summary: { tool: "compute_sql", code: parsed.data.query, output: res.output, durationMs: res.durationMs },
      toolResultText: res.output,
    };
  }
  return { summary: null, toolResultText: `Unknown tool "${name}".` };
}

export interface CodeVerificationReport {
  readonly checkedBlocks: number;
  readonly errors: readonly { lang: string; blockIndex: number; message: string }[];
  readonly notes: readonly string[];
}

const FENCED_BLOCK_REGEX = /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g;

/**
 * Deterministic extrinsic verifier for fenced JSON, JavaScript, and self-contained SQL blocks ([MI] p.14).
 * Never relies on LLM self-critique; uses real parsers (JSON.parse, V8 vm.Script, SQLite).
 * SQL blocks run only inside the isolated PAL sandbox process (see SANDBOX_SCRIPT).
 */
export async function verifyFencedCodeBlocks(
  markdown: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<CodeVerificationReport> {
  let checkedBlocks = 0;
  const errors: { lang: string; blockIndex: number; message: string }[] = [];
  const notes: string[] = [];

  let blockIndex = 0;
  let match: RegExpExecArray | null;
  FENCED_BLOCK_REGEX.lastIndex = 0;
  while ((match = FENCED_BLOCK_REGEX.exec(markdown)) !== null) {
    blockIndex++;
    const lang = (match[1] ?? "").trim().toLowerCase();
    const code = (match[2] ?? "").trim();
    if (!code) continue;

    if (lang === "json") {
      checkedBlocks++;
      try {
        JSON.parse(code);
        notes.push(`JSON block #${blockIndex} valid`);
      } catch (err) {
        errors.push({ lang: "json", blockIndex, message: err instanceof Error ? err.message : String(err) });
      }
    } else if (lang === "js" || lang === "javascript" || lang === "mjs" || lang === "cjs") {
      checkedBlocks++;
      try {
        // Check module/script syntax via V8 parser without executing anything.
        new vm.Script(code.replace(/^\s*export\s+(?:default\s+)?/gm, "").replace(/^\s*import\s+.*$/gm, ""));
        notes.push(`JS block #${blockIndex} syntax valid`);
      } catch (err) {
        errors.push({ lang, blockIndex, message: err instanceof Error ? err.message : String(err) });
      }
    } else if (lang === "sql" || lang === "sqlite") {
      // Verify self-contained DDL+query scripts or pure constant SELECTs deterministically.
      if (/\bCREATE\s+TABLE\b/i.test(code) && !FORBIDDEN_SQL.test(code)) {
        checkedBlocks++;
        const res = await runPalSql({ query: code }, signal);
        if (res.ok) notes.push(`SQL block #${blockIndex} executed cleanly`);
        else errors.push({ lang: "sql", blockIndex, message: res.output });
      }
    }
  }

  return { checkedBlocks, errors, notes };
}
