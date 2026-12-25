import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { AppError, type ContainerEnvironment, type ContainerProblem, type ToolPreview, type ToolSpec } from "@co/core";
import { lineDiff } from "./diff.ts";
import type { GmailMailboxes, GmailSummary } from "./gmail.ts";
import { GMAIL_TOOL_NAMES, gmailDraft, gmailLabel, gmailRead, gmailSearch } from "./gmail-tools.ts";
import type { TriageService } from "./triage.ts";
import type { WebClient } from "./web-search.ts";
import { WEB_TOOL_NAMES, webRead, webSearch } from "./web-tools.ts";
import { isInsideAppData, isSecretFile, resolveInside } from "./path-guard.ts";
import { MAX_PDF_BYTES, extractPdfFile, formatPdfText, isPdfPath } from "./pdf.ts";

const MAX_READ_BYTES = 64 * 1024;
const MAX_OUTPUT_CHARS = 8_000;
const MAX_LIST_ENTRIES = 300;
/** SEARCH_BUDGET_MS usually ends a search first. */
const MAX_SEARCH_FILES = 5_000;
const MAX_SEARCH_MATCHES = 60;
const MAX_SCOUT_ENTRIES = 160;
export const SHELL_TIMEOUT_MS = 120_000;

const MAX_REGEX_LINE_CHARS = 2_000;
const SEARCH_BUDGET_MS = 8_000;
const REGEX_FILE_TIMEOUT_MS = 1_500;

/**
 * Model-chosen regexes may backtrack catastrophically ((a+)+$, a*a*a*b), and a running JS regex cannot be
 * interrupted, so regex-mode fs_search matches inside a worker that is terminated on a deadline ([SEC-05]).
 */
const REGEX_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const re = new RegExp(workerData.pattern, workerData.flags);
parentPort.on("message", (msg) => {
  const lines = msg.text.split(/\\r?\\n/);
  const hits = [];
  for (let i = 0; i < lines.length && hits.length < msg.max; i++) {
    const l = lines[i];
    if (re.test(l.length > msg.limit ? l.slice(0, msg.limit) : l)) hits.push(i);
  }
  parentPort.postMessage(hits);
});
`;

interface LineMatcher {
  match(text: string, max: number): Promise<number[]>;
  close(): void;
}

function literalMatcher(query: string, caseSensitive: boolean): LineMatcher {
  const needle = caseSensitive ? query : query.toLowerCase();
  return {
    async match(text, max) {
      const hits: number[] = [];
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < max; i++) {
        if ((caseSensitive ? lines[i]! : lines[i]!.toLowerCase()).includes(needle)) hits.push(i);
      }
      return hits;
    },
    close() {},
  };
}

function regexWorkerMatcher(pattern: string, flags: string): LineMatcher {
  const worker = new Worker(REGEX_WORKER, { eval: true, workerData: { pattern, flags }, env: {}, resourceLimits: { maxOldGenerationSizeMb: 64 } });
  worker.unref();
  return {
    match(text, max) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          void worker.terminate();
          reject(new AppError("timeout", `That regex took over ${REGEX_FILE_TIMEOUT_MS / 1000} s on one file. Simplify it (avoid nested repetition like (a+)+) or use a literal search.`));
        }, REGEX_FILE_TIMEOUT_MS);
        const onMessage = (hits: number[]) => {
          cleanup();
          resolve(hits);
        };
        const onError = (err: Error) => {
          cleanup();
          reject(new AppError("validation_failed", `Search regex failed: ${err.message}`));
        };
        const cleanup = () => {
          clearTimeout(timer);
          worker.off("message", onMessage);
          worker.off("error", onError);
        };
        worker.on("message", onMessage);
        worker.on("error", onError);
        worker.postMessage({ text, max, limit: MAX_REGEX_LINE_CHARS });
      });
    },
    close() {
      void worker.terminate();
    },
  };
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", ".turbo", ".vite-temp", ".container-python"]);

/** Env passed to commands: enough to run tools on Windows, no secrets (research 4.5). */
const ENV_ALLOW = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
];

export function scrubbedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (ENV_ALLOW.includes(k.toUpperCase())) out[k] = v;
  return out;
}

export function truncate(text: string, max = MAX_OUTPUT_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… [${text.length - max} more characters cut]`;
}

export interface ToolContext {
  readonly rootReal: string;
  readonly readOnly: boolean;
  readonly signal: AbortSignal;
  /** The connected mailboxes, when Gmail is connected (ADR-0009, ADR-0019 for several accounts). */
  readonly gmail?: GmailMailboxes | undefined;
  /** The user's earlier label decisions (ADR-0028). Absent in sensitive folders. */
  readonly triage?: TriageService | undefined;
  /** Called with every email a scheduled run is shown, so its review can list the ones it left alone. */
  readonly sawEmails?: ((account: string, emails: readonly GmailSummary[]) => void) | undefined;
  /** OCR readings already made for a PDF (by SHA-256), so scanned pages read once show up here too. */
  readonly ocrCache?: (sha256: string) => ReadonlyMap<number, string>;
  /** Present when the folder's commands run in a container; they must then never run on the PC (ADR-0034). */
  readonly container?: CommandContainer | undefined;
  /** Present only when the task was started with web research (ADR-0014). */
  readonly web?: WebClient | undefined;
  /** Searches the folder's index by meaning and keywords. Absent when the folder isn't indexed, or is sensitive. */
  readonly folderSearch?: ((question: string, signal: AbortSignal) => Promise<FolderSearchHit | null>) | undefined;
}

export interface CommandContainer {
  readonly environment: ContainerEnvironment;
  /** Why a command can't start right now, or null. */
  problem(): Promise<ContainerProblem | null>;
  run(argv: readonly string[], opts: { readonly internet: boolean }): Promise<CommandResult>;
}

export interface FolderSearchHit {
  readonly cragStatus: "grounded" | "ambiguous" | "abstained";
  readonly passages: readonly { readonly source: string; readonly startLine?: number | undefined; readonly endLine?: number | undefined; readonly content: string }[];
}

export interface ToolDefinition<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly description: string;
  readonly input: S;
  readonly mutating: boolean;
  /** Returns content the model didn't write (files, command output): the prompt-injection surface. */
  readonly ingestsUntrusted: boolean;
  /** Can carry data off the machine (network, git push, …). */
  readonly egress: boolean;
  /** Relative workspace path mutated by this call, if any (used for deterministic rollback snapshots). */
  targetPath?(args: z.output<S>): string;
  preview(args: z.output<S>, ctx: ToolContext): Promise<ToolPreview>;
  run(args: z.output<S>, ctx: ToolContext): Promise<string>;
}

function define<S extends z.ZodType>(def: ToolDefinition<S>): ToolDefinition<S> {
  return def;
}

const relLabel = (ctx: ToolContext, p: string) => path.relative(ctx.rootReal, p) || ".";

export const fsList = define({
  name: "fs_list",
  description: "List files and folders at a path inside the workspace (relative paths, '.' for the root).",
  input: z.strictObject({ path: z.string().default(".") }),
  mutating: false,
  ingestsUntrusted: true,
  egress: false,
  preview: async () => ({ kind: "none" }),
  async run(args, ctx) {
    const dir = await resolveInside(ctx.rootReal, args.path);
    const entries = await readdir(dir, { withFileTypes: true });
    const lines = entries
      .filter((e) => e.name !== "node_modules" && e.name !== ".git")
      .slice(0, MAX_LIST_ENTRIES)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    return lines.length ? lines.join("\n") + (entries.length > MAX_LIST_ENTRIES ? `\n… ${entries.length - MAX_LIST_ENTRIES} more` : "") : "(empty folder)";
  },
});

export const fsSearch = define({
  name: "fs_search",
  description: "Search UTF-8 text files inside the workspace for a literal string or regular expression. Returns matching path:line snippets.",
  input: z.strictObject({
    query: z.string().min(1).max(300),
    path: z.string().default("."),
    regex: z.boolean().optional(),
    caseSensitive: z.boolean().optional(),
  }),
  mutating: false,
  ingestsUntrusted: true,
  egress: false,
  preview: async () => ({ kind: "none" }),
  async run(args, ctx) {
    const startDir = await resolveInside(ctx.rootReal, args.path);
    const flags = args.caseSensitive ? "" : "i";
    if (args.regex) {
      try {
        new RegExp(args.query, flags);
      } catch (err) {
        throw new AppError("validation_failed", `Invalid search regex: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const matcher = args.regex ? regexWorkerMatcher(args.query, flags) : literalMatcher(args.query, args.caseSensitive ?? false);
    const deadline = Date.now() + SEARCH_BUDGET_MS;

    const hits: string[] = [];
    let visitedFiles = 0;

    async function walk(current: string): Promise<void> {
      if (ctx.signal.aborted || Date.now() > deadline || visitedFiles >= MAX_SEARCH_FILES || hits.length >= MAX_SEARCH_MATCHES || isInsideAppData(current)) return;
      const info = await stat(current).catch(() => null);
      if (!info) return;
      if (info.isFile()) {
        visitedFiles++;
        if (isSecretFile(path.relative(ctx.rootReal, current))) return;
        let text: string;
        if (isPdfPath(current)) {
          // A PDF is searched as the text fs_read shows, so a hit's line number works with fs_read startLine.
          if (info.size > MAX_PDF_BYTES) return;
          const budget = AbortSignal.any([ctx.signal, AbortSignal.timeout(Math.max(1, deadline - Date.now()))]);
          const pdf = await extractPdfFile(current, budget).catch(() => null);
          if (!pdf) return;
          text = formatPdfText(pdf, ctx.ocrCache?.(pdf.sha256));
        } else {
          if (info.size > 512 * 1024) return;
          const buf = await readFile(current).catch(() => null);
          if (!buf || buf.includes(0)) return;
          text = buf.toString("utf8");
        }
        const rel = path.relative(ctx.rootReal, current).replace(/\\/g, "/");
        const lines = text.split(/\r?\n/);
        for (const i of await matcher.match(text, MAX_SEARCH_MATCHES - hits.length)) {
          hits.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 180)}`);
        }
        return;
      }
      if (!info.isDirectory()) return;
      const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (visitedFiles >= MAX_SEARCH_FILES || hits.length >= MAX_SEARCH_MATCHES) break;
        if (entry.isSymbolicLink() || SKIP_DIRS.has(entry.name)) continue;
        await walk(path.join(current, entry.name));
      }
    }

    try {
      await walk(startDir);
    } finally {
      matcher.close();
    }
    const partial = visitedFiles >= MAX_SEARCH_FILES || Date.now() > deadline;
    const searched = `the first ${visitedFiles} file${visitedFiles === 1 ? "" : "s"}. The folder has more: search a subfolder with "path".`;
    if (hits.length === 0) return partial ? `No matches in ${searched}` : `No matches for "${args.query}".`;
    return hits.join("\n") + (hits.length >= MAX_SEARCH_MATCHES ? `\n… (capped at ${MAX_SEARCH_MATCHES} matches)` : partial ? `\n… (only ${searched})` : "");
  },
});

/** Lines startLine..endLine (1-based) of a text, numbered, with the same 200-line default window fs_read uses. */
function readLineRange(text: string, startLine: number | undefined, endLine: number | undefined): string {
  const allLines = text.split(/\r?\n/);
  const start = Math.max(1, startLine ?? 1);
  const end = Math.min(allLines.length, Math.max(start, endLine ?? start + 199));
  const numbered = allLines.slice(start - 1, end).map((l, idx) => `${start + idx}: ${l}`);
  return truncate(`Lines ${start}-${end} of ${allLines.length}:\n${numbered.join("\n")}`);
}

export const fsRead = define({
  name: "fs_read",
  description:
    "Read a UTF-8 text file or a PDF inside the workspace (a PDF comes back as text with [page N] markers). Optionally pass startLine and endLine (1-based) to read a specific slice with line numbers.",
  input: z.strictObject({
    path: z.string().min(1),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
  }),
  mutating: false,
  ingestsUntrusted: true,
  egress: false,
  preview: async () => ({ kind: "none" }),
  async run(args, ctx) {
    const file = await resolveInside(ctx.rootReal, args.path);
    if (isSecretFile(path.relative(ctx.rootReal, file))) {
      throw new AppError("forbidden", `${args.path} looks like a credentials file (keys, tokens, .env), so it stays out of model context.`);
    }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new AppError("not_found", `${args.path} is not a file.`);
    if (isPdfPath(file)) {
      const pdf = await extractPdfFile(file, ctx.signal);
      const text = formatPdfText(pdf, ctx.ocrCache?.(pdf.sha256));
      if (args.startLine === undefined && args.endLine === undefined) {
        return text.length > MAX_READ_BYTES
          ? `${text.slice(0, MAX_READ_BYTES)}\n… [the PDF's text is ${text.length} characters; only the first 64 KB shown. Pass startLine and endLine to read further.]`
          : text;
      }
      return readLineRange(text, args.startLine, args.endLine);
    }
    const buf = await readFile(file);
    if (args.startLine !== undefined || args.endLine !== undefined) return readLineRange(buf.toString("utf8"), args.startLine, args.endLine);
    const text = buf.subarray(0, MAX_READ_BYTES).toString("utf8");
    return buf.length > MAX_READ_BYTES ? `${text}\n… [file is ${buf.length} bytes; only the first 64 KB shown]` : text;
  },
});

export const fsWrite = define({
  name: "fs_write",
  description: "Create or overwrite a UTF-8 text file inside the workspace with the full new content. For small edits to existing files, prefer fs_edit. The user approves every write.",
  input: z.strictObject({ path: z.string().min(1), content: z.string().max(1_000_000) }),
  mutating: true,
  ingestsUntrusted: false,
  egress: false,
  targetPath: (args) => args.path,
  async preview(args, ctx) {
    const file = await resolveInside(ctx.rootReal, args.path);
    const before = await readFile(file, "utf8").catch(() => null);
    const { diff, added, removed } = lineDiff(before ?? "", args.content);
    return {
      kind: "write",
      path: relLabel(ctx, file),
      workspace: ctx.rootReal,
      diff: truncate(diff, 40_000),
      added,
      removed,
      isNew: before === null,
      proposedContent: args.content,
    };
  },
  async run(args, ctx) {
    const file = await resolveInside(ctx.rootReal, args.path);
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.co-tmp-${process.pid}`;
    await writeFile(tmp, args.content, "utf8");
    await rename(tmp, file); // atomic replace
    return `Wrote ${relLabel(ctx, file)} (${Buffer.byteLength(args.content)} bytes).`;
  },
});

const FsEditInput = z.strictObject({
  path: z.string().min(1),
  target: z.string().max(200_000).optional(),
  replacement: z.string().max(200_000).optional(),
  /** Optional full-file override used when the user edits the proposed result directly in the approval gate. */
  content: z.string().max(1_000_000).optional(),
});

/** The file's text. Another encoding is refused: writing it back would replace every æ, é or £ in it. */
function utf8Text(bytes: Buffer, name: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (err) {
    throw new AppError("validation_failed", `${name} isn't saved as UTF-8 text, so editing it would damage its special characters. Save it as UTF-8 first.`, { cause: err });
  }
}

async function computeFsEditPreview(args: z.output<typeof FsEditInput>, ctx: ToolContext): Promise<Extract<ToolPreview, { kind: "write" }>> {
  const file = await resolveInside(ctx.rootReal, args.path);
  const bytes = await readFile(file).catch(() => null);
  const before = bytes && utf8Text(bytes, args.path);
  if (before === null) throw new AppError("not_found", `${args.path} does not exist yet; use fs_write to create a new file.`);
  let after: string;
  if (args.content !== undefined) {
    after = args.content;
  } else {
    if (!args.target) throw new AppError("validation_failed", "fs_edit requires a non-empty `target` string matching existing file text.");
    // An ambiguous target would silently edit the first match, which may not be the one the model meant.
    const assertUnique = (haystack: string, needle: string) => {
      const second = haystack.indexOf(needle, haystack.indexOf(needle) + 1);
      if (second >= 0) {
        throw new AppError("validation_failed", `Target snippet matches more than one place in ${args.path}. Include more surrounding lines so it is unique.`);
      }
    };
    if (!before.includes(args.target)) {
      const normBefore = before.replace(/\r\n/g, "\n");
      const normTarget = args.target.replace(/\r\n/g, "\n");
      if (!normBefore.includes(normTarget)) {
        throw new AppError("validation_failed", `Target snippet was not found verbatim in ${args.path}. Call fs_read first to copy exact whitespace.`);
      }
      assertUnique(normBefore, normTarget);
      // Function replacements throughout: a string replacement would interpret $$, $&, $' and $` patterns,
      // silently turning `$${price}` into `${price}` in the written file.
      const replacementLf = (args.replacement ?? "").replace(/\r\n/g, "\n");
      const replacedLf = normBefore.replace(normTarget, () => replacementLf);
      after = before.includes("\r\n") ? replacedLf.replace(/\n/g, "\r\n") : replacedLf;
    } else {
      assertUnique(before, args.target);
      const replacement = args.replacement ?? "";
      after = before.replace(args.target, () => replacement);
    }
  }
  const { diff, added, removed } = lineDiff(before, after);
  return {
    kind: "write",
    path: relLabel(ctx, file),
    workspace: ctx.rootReal,
    diff: truncate(diff, 40_000),
    added,
    removed,
    isNew: false,
    proposedContent: after,
  };
}

export const fsEdit = define({
  name: "fs_edit",
  description:
    "Surgically replace an exact contiguous block (`target`) inside an existing UTF-8 file with `replacement` (or provide `content` if replacing the edited result). Faster and safer than rewriting the whole file. The user approves every edit.",
  input: FsEditInput,
  mutating: true,
  ingestsUntrusted: false,
  egress: false,
  targetPath: (args) => args.path,
  preview: (args, ctx) => computeFsEditPreview(args, ctx),
  async run(args, ctx) {
    const file = await resolveInside(ctx.rootReal, args.path);
    const preview = await computeFsEditPreview(args, ctx);
    const tmp = `${file}.co-tmp-${process.pid}`;
    await writeFile(tmp, preview.proposedContent ?? "", "utf8");
    await rename(tmp, file);
    return `Edited ${relLabel(ctx, file)} (+${preview.added} -${preview.removed} lines).`;
  },
});

const CONTAINER_PROGRAMS: Readonly<Record<ContainerEnvironment, string>> = {
  node: "Node 24 with npm and npx",
  python: "Python 3 with pip (use python -m)",
};
const containerNote = (env: ContainerEnvironment) => `on Linux in a container that has ${CONTAINER_PROGRAMS[env]}`;

/** The planner's advice on commands for a container folder; the rest of its prompt is the same. */
export const containerPlannerLine = (env: ContainerEnvironment): string =>
  `Commands and check commands run ${containerNote(env)}. They see only this folder and have no internet unless the user allows it.`;

const containerShellDescription = (env: ContainerEnvironment): string =>
  `Run one program with arguments in the workspace root, without a shell (argv[0] is the program). It runs ${containerNote(env)} and sees only this folder. Set internet to true only when the command must download something. Times out after 120 s. The user approves every command.`;

export const shell = define({
  name: "shell",
  description:
    'Run one program with arguments in the workspace root, without a shell (argv[0] is the program). For npm/npx and other .cmd tools use ["cmd", "/c", "npm", ...]. Times out after 120 s. The user approves every command.',
  input: z.strictObject({ argv: z.array(z.string().max(2000)).min(1).max(50), internet: z.boolean().optional().describe("Allow internet for this command") }),
  mutating: true,
  ingestsUntrusted: false,
  egress: true,
  preview: async (args, ctx) => ({
    kind: "command",
    argv: args.argv,
    cwd: ctx.rootReal,
    timeoutMs: SHELL_TIMEOUT_MS,
    ...(ctx.container ? { container: { environment: ctx.container.environment, internet: args.internet ?? false, problem: await ctx.container.problem() } } : {}),
  }),
  run: async (args, ctx) => formatCommandResult(await runWorkspaceCommand(args.argv, ctx, { internet: args.internet ?? false })),
});

export interface CommandResult {
  readonly exitCode: number | null;
  readonly killedBy: string | null;
  readonly output: string;
}

export function formatCommandResult(r: CommandResult): string {
  const status = r.killedBy ? `killed by ${r.killedBy} (timeout ${SHELL_TIMEOUT_MS / 1000} s)` : `exit code ${r.exitCode}`;
  return `${status}\n${r.output}`;
}

/** The one way a task's command runs: in the folder's container when it has one, otherwise on the PC. */
export function runWorkspaceCommand(argv: readonly string[], ctx: ToolContext, opts: { readonly internet: boolean }): Promise<CommandResult> {
  return ctx.container ? ctx.container.run(argv, opts) : runCommand(argv, ctx.rootReal, ctx.signal);
}

export function runCommand(argv: readonly string[], cwd: string, signal: AbortSignal): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const [cmd, ...rest] = argv;
    if (!cmd) return reject(new AppError("validation_failed", "Empty command."));
    let out = "";
    const child = spawn(cmd, rest, { cwd, shell: false, env: scrubbedEnv(process.env), signal, timeout: SHELL_TIMEOUT_MS, windowsHide: true });
    const collect = (b: Buffer) => {
      if (out.length < MAX_OUTPUT_CHARS * 2) out += b.toString("utf8");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (signal.aborted) return reject(new AppError("aborted", "Command cancelled.", { cause: err }));
      const hint = err.code === "ENOENT" || err.code === "EINVAL" ? ' (for .cmd/.bat tools use ["cmd", "/c", ...])' : "";
      reject(new AppError("engine_error", `Couldn't start ${cmd}: ${err.message}${hint}`, { cause: err }));
    });
    child.on("close", (code, sig) => resolve({ exitCode: code, killedBy: sig, output: truncate(out) }));
  });
}

/**
 * Zero-token deterministic Repo Scout pass: gives the planner an accurate nested file map
 * (up to depth 3) plus package.json script names so it never guesses paths blindly.
 */
export async function scoutWorkspace(rootReal: string, signal: AbortSignal): Promise<string> {
  const lines: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (signal.aborted || depth > 3 || lines.length >= MAX_SCOUT_ENTRIES) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const sorted = [...entries]
      .filter((e) => !e.isSymbolicLink() && !SKIP_DIRS.has(e.name))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    for (const e of sorted) {
      if (lines.length >= MAX_SCOUT_ENTRIES) break;
      const rel = path.relative(rootReal, path.join(dir, e.name)).replace(/\\/g, "/");
      lines.push(e.isDirectory() ? `${rel}/` : rel);
      if (e.isDirectory() && depth < 3) {
        await walk(path.join(dir, e.name), depth + 1);
      }
    }
  }
  await walk(rootReal, 1);

  let manifestNote = "";
  const pkgRaw = await readFile(path.join(rootReal, "package.json"), "utf8").catch(() => null);
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as { name?: unknown; scripts?: Record<string, unknown> };
      const scriptKeys = pkg.scripts ? Object.keys(pkg.scripts).slice(0, 12) : [];
      if (scriptKeys.length > 0) {
        manifestNote = `\npackage.json scripts: ${scriptKeys.join(", ")}`;
      }
    } catch {
      // ignore malformed package.json
    }
  }
  const tree = lines.length > 0 ? lines.join("\n") : "(empty folder)";
  const cap = lines.length >= MAX_SCOUT_ENTRIES ? `\n… (first ${MAX_SCOUT_ENTRIES} entries shown)` : "";
  return truncate(`${tree}${cap}${manifestNote}`, 3_500);
}

const FOLDER_SEARCH_PASSAGES = 5;
const FOLDER_PASSAGE_CHARS = 1_400;

export const folderSearch = define({
  name: "folder_search",
  description:
    "Ask a question about the folder's documents and get the passages that best answer it, each with its file and page or lines. Use it to find what files say about a topic; use fs_search for an exact word or code symbol, and fs_read to open the place it names.",
  input: z.strictObject({ question: z.string().trim().min(3).max(400) }),
  mutating: false,
  ingestsUntrusted: true,
  egress: false,
  preview: async () => ({ kind: "none" }),
  async run(args, ctx) {
    if (!ctx.folderSearch) throw new AppError("validation_failed", "This folder isn't indexed, so it can't be searched by question. Use fs_search instead.");
    const hit = await ctx.folderSearch(args.question, ctx.signal);
    if (!hit || hit.passages.length === 0) return "No passages found. Try other words, or fs_search for an exact term.";
    const verdict = { grounded: "These passages look relevant.", ambiguous: "These passages may only partly answer the question.", abstained: "These passages probably don't answer the question; say so if nothing better turns up." }[hit.cragStatus];
    const body = hit.passages
      .slice(0, FOLDER_SEARCH_PASSAGES)
      .map((p, i) => {
        const where = p.source.includes("#page=") || p.startLine === undefined ? p.source : `${p.source}:L${p.startLine}-L${p.endLine}`;
        return `${i + 1}. ${where}\n${p.content.length > FOLDER_PASSAGE_CHARS ? `${p.content.slice(0, FOLDER_PASSAGE_CHARS)}…` : p.content}`;
      })
      .join("\n\n");
    return truncate(`${verdict}\n\n${body}`);
  },
});

/** Typed registry: add a tool here and it becomes available to plans. */
export const TOOLS = {
  fs_list: fsList,
  fs_search: fsSearch,
  folder_search: folderSearch,
  fs_read: fsRead,
  fs_edit: fsEdit,
  fs_write: fsWrite,
  shell,
  gmail_search: gmailSearch,
  gmail_read: gmailRead,
  gmail_label: gmailLabel,
  gmail_draft: gmailDraft,
  web_search: webSearch,
  web_read: webRead,
} as const satisfies Record<string, ToolDefinition>;
export type ToolName = keyof typeof TOOLS;

export function isToolName(name: string): name is ToolName {
  return Object.hasOwn(TOOLS, name);
}

export function toolSpec(name: ToolName, container: ContainerEnvironment | null = null): ToolSpec {
  const t = TOOLS[name];
  const schema = z.toJSONSchema(t.input) as Record<string, unknown>;
  delete schema["$schema"];
  // On the PC there is nothing to switch, so the model isn't offered it.
  if (name === "shell" && !container) delete (schema["properties"] as Record<string, unknown>)["internet"];
  return { name: t.name, description: describeTool(name, container), parameters: schema };
}

const describeTool = (name: ToolName, container: ContainerEnvironment | null): string =>
  name === "shell" && container ? containerShellDescription(container) : TOOLS[name].description;

/** Tools a run may be offered: the Gmail ones only while a mailbox is connected, the web ones only for web-research tasks. */
export function offeredTools(readOnly: boolean, gmailConnected = false, webResearch = false, folderIndexed = false): ToolName[] {
  return (Object.keys(TOOLS) as ToolName[]).filter(
    (n) => (!readOnly || !TOOLS[n].mutating) && (gmailConnected || !GMAIL_TOOL_NAMES.has(n)) && (webResearch || !WEB_TOOL_NAMES.has(n)) && (folderIndexed || n !== "folder_search"),
  );
}

export function toolCatalog(
  readOnly: boolean,
  sensitive = false,
  gmailConnected = false,
  webResearch = false,
  folderIndexed = false,
  container: ContainerEnvironment | null = null,
): string {
  return offeredTools(readOnly, gmailConnected, webResearch, folderIndexed)
    .map((n) => {
      const note = TOOLS[n].mutating
        ? " (changes things; needs user approval)"
        : TOOLS[n].egress
          ? " (goes online; needs user approval)"
          : sensitive
            ? " (sensitive workspace; needs user approval)"
            : "";
      return `- ${n}${note}: ${describeTool(n, container)}`;
    })
    .join("\n");
}
