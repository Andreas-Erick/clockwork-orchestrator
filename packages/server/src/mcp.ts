import { spawn } from "node:child_process";
import { z } from "zod";
import { AppError, type McpServerConfig, type McpServerMark, type McpToolInfo, type ToolSpec } from "@co/core";
import { MAX_LINE_BYTES, readTextCapped } from "@co/providers";
import type { Logger } from "./log.ts";
import { mcpLaunchHash, mcpToolsFingerprint, type McpMarkRecorder, type McpObservation } from "./mcp-mark.ts";
import { scrubbedEnv, truncate } from "./tools.ts";

/**
 * Pluggable Model Context Protocol (MCP) Client & Tool Router ([MS] p.22, 26–27; research G4, G12, flagship 5.3):
 * - Supports stdio and Streamable HTTP, dual-era: the stateless 2026-07-28 revision (per-request `_meta`, no
 *   handshake) first, falling back to the 2025-11-25 `initialize` handshake for legacy servers. The era is
 *   probed with `server/discover` and cached per launch configuration.
 * - Blocks cloud metadata IP 169.254.169.254 on HTTP MCP endpoints ([MS] p.27).
 * - Cancels explicitly when aborted (`notifications/cancelled` on stdio and legacy HTTP; closing the response
 *   stream on modern HTTP, research G4).
 * - Assay Marks: a server whose launch or tool list differs from its pinned mark is quarantined (see mcp-mark.ts).
 * - Dynamic Tool Router narrows tool catalogs >12 items down to top relevant schemas per turn,
 *   preventing multiplicative multi-step tool failure (0.90^5 = 59%, [MS] p.26).
 */

export const MCP_MODERN_VERSION = "2026-07-28";
export const MCP_LEGACY_VERSION = "2025-11-25";
const MCP_TIMEOUT_MS = 30_000;
/** A legacy stdio server may never answer an unknown pre-`initialize` request; this long without a reply means legacy. */
const MCP_PROBE_TIMEOUT_MS = 5_000;
const CLIENT_INFO = { name: "Clockwork Orchestrator", version: "0.2.0" };
export const TOOL_ROUTER_THRESHOLD = 12;
export const ROUTED_MCP_TOOL_CAP = 6;

/** Error codes the 2026-07-28 spec reserves (HeaderMismatch, MissingRequiredClientCapability, UnsupportedProtocolVersion). */
const UNSUPPORTED_PROTOCOL_VERSION = -32022;
const MODERN_ERROR_CODES: ReadonlySet<number> = new Set([-32020, -32021, UNSUPPORTED_PROTOCOL_VERSION]);
const METHOD_NOT_FOUND = -32601;

export type McpEra = "modern" | "legacy";
/** Era per launch configuration (the spec lets clients cache it per server process / origin); dropped on any failure. */
const eraCache = new Map<string, McpEra>();

const JsonRpcEnvelope = z.looseObject({
  id: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number().optional(), message: z.string().optional(), data: z.unknown().optional() }).optional(),
});
type JsonRpcEnvelope = z.infer<typeof JsonRpcEnvelope>;

/** 2026-07-28 results carry `resultType`; earlier servers omit it, which MUST be read as "complete". */
const ResultType = z.string().optional();

const DiscoverResult = z.looseObject({ resultType: ResultType, supportedVersions: z.array(z.string()) });
const UnsupportedVersionData = z.looseObject({ supported: z.array(z.string()) });
const InitializeResult = z.looseObject({ protocolVersion: z.string().optional() });

const ToolsListResult = z.looseObject({
  resultType: ResultType,
  tools: z.array(
    z.looseObject({
      name: z.string().min(1).max(64),
      description: z.string().optional(),
      inputSchema: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

const ToolCallResult = z.looseObject({
  resultType: ResultType,
  content: z.array(z.looseObject({ type: z.string().optional(), text: z.string().optional() })).optional(),
  /** Any JSON value since 2026-07-28 (an object before). */
  structuredContent: z.unknown().optional(),
  isError: z.boolean().optional(),
});

export function assertSafeMcpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError("validation_failed", "Invalid MCP server URL.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new AppError("validation_failed", "MCP URL must use http:// or https://.");
  }
  // Loopback and LAN MCP servers are legitimate (the user adds them on purpose); cloud metadata and link-local are not ([SEC-12]).
  // WHATWG URL parsing already normalizes decimal/hex/octal IPv4 forms (http://2852039166/ -> 169.254.169.254).
  const host = parsed.hostname.toLowerCase();
  const v6 = host.startsWith("[") ? host.slice(1, -1) : "";
  const v6LinkLocal = /^fe[89ab][0-9a-f]:/.test(v6);
  const v6MappedLinkLocal = /^::ffff:(169.254.|a9fe:)/.test(v6);
  if (host.startsWith("169.254.") || host === "[fd00:ec2::254]" || v6LinkLocal || v6MappedLinkLocal || host === "metadata.google.internal") {
    throw new AppError("forbidden", "Link-local metadata addresses (169.254.169.254) are blocked.");
  }
  return parsed;
}

export function qualifyMcpToolName(serverName: string, toolName: string): string {
  const cleanServer = serverName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 20) || "mcp";
  const cleanTool = toolName.replace(/[^a-zA-Z0-9_.-]/g, "_").slice(0, 40);
  return `mcp__${cleanServer}__${cleanTool}`;
}

/**
 * Lightweight lexical Tool Router ([MS] p.26): when total tools exceed 12–15 schemas,
 * selects the top `maxTools` MCP schemas matching the goal so local models aren't overwhelmed.
 */
export function routeMcpToolsForGoal(
  goal: string,
  tools: readonly McpToolInfo[],
  builtInCount: number,
  maxMcpTools = ROUTED_MCP_TOOL_CAP,
): McpToolInfo[] {
  if (builtInCount + tools.length <= TOOL_ROUTER_THRESHOLD) return [...tools];
  const terms = (goal.toLowerCase().match(/[a-z0-9_]{2,40}/g) ?? []).filter((t) => t.length >= 2);
  const scored = tools.map((tool) => {
    const hay = `${tool.serverName} ${tool.name} ${tool.description}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (tool.name.toLowerCase().includes(term)) score += 3;
      else if (hay.includes(term)) score += 1;
    }
    return { tool, score };
  });
  return scored
    .sort((a, b) => b.score - a.score || a.tool.qualifiedName.localeCompare(b.tool.qualifiedName))
    .slice(0, maxMcpTools)
    .map((s) => s.tool);
}

export function mcpToolToSpec(tool: McpToolInfo): ToolSpec {
  return {
    name: tool.qualifiedName,
    description: `[MCP ${tool.serverName}] ${tool.description || tool.name}`,
    parameters: Object.keys(tool.parameters).length > 0 ? tool.parameters : { type: "object", properties: {} },
  };
}

/** Per-request metadata that replaces the handshake in 2026-07-28. */
function withModernMeta(params: Record<string, unknown>): Record<string, unknown> {
  return {
    ...params,
    _meta: {
      "io.modelcontextprotocol/protocolVersion": MCP_MODERN_VERSION,
      "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  };
}

const initializeParams = () => ({ protocolVersion: MCP_LEGACY_VERSION, capabilities: {}, clientInfo: CLIENT_INFO });

function unsupportedVersions(serverName: string, supported: readonly string[]): AppError {
  return new AppError(
    "engine_error",
    `MCP server "${serverName}" speaks protocol ${supported.join(", ") || "(none listed)"}; Clockwork speaks ${MCP_MODERN_VERSION} and ${MCP_LEGACY_VERSION}.`,
  );
}

/** Which era a version list allows, preferring modern. */
function eraFromVersions(serverName: string, supported: readonly string[]): McpEra {
  if (supported.includes(MCP_MODERN_VERSION)) return "modern";
  if (supported.includes(MCP_LEGACY_VERSION)) return "legacy";
  throw unsupportedVersions(serverName, supported);
}

/**
 * Reads a `server/discover` probe answer (2026-07-28 versioning: backward compatibility). A DiscoverResult or a
 * recognized modern error means a modern server; any other error, a non-discover result or silence means legacy.
 */
function eraFromProbe(serverName: string, env: JsonRpcEnvelope | null): McpEra {
  if (env === null) return "legacy";
  if (env.error) {
    const code = env.error.code;
    if (code === UNSUPPORTED_PROTOCOL_VERSION) {
      const data = UnsupportedVersionData.safeParse(env.error.data);
      return eraFromVersions(serverName, data.success ? data.data.supported : []);
    }
    if (code !== undefined && MODERN_ERROR_CODES.has(code)) {
      throw new AppError("engine_error", `MCP server "${serverName}" rejected the request: ${env.error.message ?? `error ${code}`}`);
    }
    return "legacy";
  }
  const discovered = DiscoverResult.safeParse(env.result);
  return discovered.success ? eraFromVersions(serverName, discovered.data.supportedVersions) : "legacy";
}

/** The `result` of a response, or an error naming the server. Rejects interim (multi-round-trip) results. */
function unwrapResult<T>(serverName: string, method: string, env: JsonRpcEnvelope | null, schema: z.ZodType<T & { resultType?: string | undefined }>): T {
  if (env === null) throw new AppError("engine_error", `MCP server "${serverName}" returned an invalid JSON-RPC payload.`);
  if (env.error) throw new AppError("engine_error", `MCP ${serverName}/${method}: ${env.error.message ?? `error ${env.error.code ?? "unknown"}`}`);
  const parsed = schema.safeParse(env.result);
  if (!parsed.success) throw new AppError("engine_error", `MCP server "${serverName}" sent an unexpected ${method} result.`);
  const resultType = parsed.data.resultType ?? "complete";
  if (resultType !== "complete") {
    throw new AppError("engine_error", `MCP server "${serverName}" asked for more input (${resultType}), which Clockwork doesn't support.`);
  }
  return parsed.data;
}

// ---------------------------------------------------------------------------------------------------------------
// Streamable HTTP

/** Header-safe value per the 2026-07-28 Value Encoding rules (Base64 sentinel for anything not plain visible ASCII). */
export function encodeMcpHeaderValue(value: string): string {
  const plain = /^[\x21-\x7E](?:[\x20-\x7E]*[\x21-\x7E])?$/.test(value) && !(value.startsWith("=?base64?") && value.endsWith("?="));
  return plain ? value : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

interface HttpReply {
  readonly status: number;
  readonly env: JsonRpcEnvelope | null;
  readonly sessionId: string | null;
}

/** Picks the response for `id` out of a JSON body or an SSE stream (which may carry progress notifications first). */
function parseHttpBody(text: string, id: string | null): JsonRpcEnvelope | null {
  const dataLines = text
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim());
  const candidates = dataLines.length > 0 ? dataLines : [text];
  let fallback: JsonRpcEnvelope | null = null;
  for (const raw of candidates) {
    if (!raw) continue;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      continue;
    }
    const env = JsonRpcEnvelope.safeParse(json);
    if (!env.success) continue;
    if (id !== null && env.data.id === id) return env.data;
    if (env.data.result !== undefined || env.data.error !== undefined) fallback = env.data;
  }
  return fallback;
}

async function postHttp(
  url: URL,
  version: string,
  message: { id: string | null; method: string; params: Record<string, unknown> },
  signal: AbortSignal,
  sessionId: string | null = null,
): Promise<HttpReply> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": version,
  };
  if (version === MCP_MODERN_VERSION) {
    headers["Mcp-Method"] = message.method;
    const name = message.params["name"];
    if (typeof name === "string") headers["Mcp-Name"] = encodeMcpHeaderValue(name);
  }
  if (sessionId) headers["Mcp-Session-Id"] = sessionId;
  const body = message.id === null
    ? { jsonrpc: "2.0", method: message.method, params: message.params }
    : { jsonrpc: "2.0", id: message.id, method: message.method, params: message.params };
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(MCP_TIMEOUT_MS)]) });
  const { text, truncated } = await readTextCapped(res, MAX_LINE_BYTES);
  if (truncated) throw new AppError("engine_error", `MCP server answered with more than ${MAX_LINE_BYTES / 1024 / 1024} MB.`);
  return { status: res.status, env: parseHttpBody(text, message.id), sessionId: res.headers.get("mcp-session-id") };
}

const newRequestId = () => `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

/** Streamable HTTP era detection: a modern request first; a 4xx without a recognized modern error means legacy. */
async function probeHttpEra(config: McpServerConfig, url: URL, signal: AbortSignal): Promise<McpEra> {
  const reply = await postHttp(url, MCP_MODERN_VERSION, { id: newRequestId(), method: "server/discover", params: withModernMeta({}) }, signal);
  if (reply.status >= 200 && reply.status < 300) return eraFromProbe(config.name, reply.env);
  if (reply.status >= 400 && reply.status < 500) {
    const code = reply.env?.error?.code;
    // 404 with a JSON-RPC "method not found" body is a modern server's answer, not a legacy endpoint's.
    if (reply.status === 404 && code === METHOD_NOT_FOUND) return "modern";
    if (code !== undefined && MODERN_ERROR_CODES.has(code)) return eraFromProbe(config.name, reply.env);
    return "legacy";
  }
  throw new AppError("engine_error", `MCP server answered with HTTP ${reply.status}.`);
}

async function rpcHttp<T>(
  config: McpServerConfig,
  era: McpEra,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<T & { resultType?: string | undefined }>,
  signal: AbortSignal,
): Promise<T> {
  const url = assertSafeMcpUrl(config.url ?? "");
  const id = newRequestId();
  const expectOk = (reply: HttpReply) => {
    if (reply.status < 200 || reply.status >= 300) {
      const detail = reply.env?.error?.message ? `: ${reply.env.error.message}` : ".";
      throw new AppError("engine_error", `MCP server answered with HTTP ${reply.status}${detail}`);
    }
    return reply;
  };

  if (era === "modern") {
    // Modern Streamable HTTP cancels by closing the response stream: the fetch abort does exactly that.
    const reply = expectOk(await postHttp(url, MCP_MODERN_VERSION, { id, method, params: withModernMeta(params) }, signal));
    return unwrapResult(config.name, method, reply.env, schema);
  }

  // Legacy (2025-11-25): initialize, then the request inside the session the server may have minted.
  const init = expectOk(await postHttp(url, MCP_LEGACY_VERSION, { id: newRequestId(), method: "initialize", params: initializeParams() }, signal));
  const initResult = unwrapResult(config.name, "initialize", init.env, InitializeResult);
  const version = initResult.protocolVersion ?? MCP_LEGACY_VERSION;
  const sessionId = init.sessionId;
  await postHttp(url, version, { id: null, method: "notifications/initialized", params: {} }, signal, sessionId);

  const onAbort = () => {
    // 2025-11-25: explicit CancelledNotification on Streamable HTTP.
    void postHttp(url, version, { id: null, method: "notifications/cancelled", params: { requestId: id, reason: "Cancelled by user" } }, AbortSignal.timeout(5_000), sessionId).catch(
      () => undefined,
    );
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const reply = expectOk(await postHttp(url, version, { id, method, params }, signal, sessionId));
    return unwrapResult(config.name, method, reply.env, schema);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// stdio

interface StdioChannel {
  /** Resolves with the response to this request; with null only when `probeTimeoutMs` elapses first. */
  request(method: string, params: Record<string, unknown>, probeTimeoutMs?: number): Promise<JsonRpcEnvelope | null>;
  notify(method: string, params: Record<string, unknown>): void;
  close(): void;
}

function openStdio(config: McpServerConfig, signal: AbortSignal): StdioChannel {
  if (!config.command) throw new AppError("validation_failed", `MCP server "${config.name}" has no command configured.`);
  const child = spawn(config.command, config.args, { shell: false, env: scrubbedEnv(process.env), windowsHide: true });

  // Drain stderr: an undrained pipe fills and blocks a chatty server (npx install output, Python warnings)
  // until the timeout, and its last words are the only clue to why it failed.
  let stderrTail = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d: string) => {
    stderrTail = (stderrTail + d).slice(-2_000);
  });
  const lastOutput = () => (stderrTail.trim() ? ` Last output: ${stderrTail.trim().slice(-500)}` : "");
  // Writing to a server that already exited raises EPIPE here; the close handler reports the exit instead.
  child.stdin.on("error", () => undefined);

  const pending = new Map<number, { resolve: (env: JsonRpcEnvelope | null) => void; reject: (err: Error) => void; timer?: NodeJS.Timeout }>();
  let nextId = 1;
  let failure: Error | null = null;
  let buffer = "";

  const write = (msg: Record<string, unknown>) => {
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    } catch {
      // the close handler reports a dead server
    }
  };

  const failAll = (err: Error) => {
    if (failure) return;
    failure = err;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    pending.clear();
    close();
  };

  const onAbort = () => {
    for (const id of pending.keys()) write({ method: "notifications/cancelled", params: { requestId: id, reason: "Aborted" } });
    failAll(new AppError("aborted", "MCP call cancelled."));
  };

  const timer = setTimeout(() => failAll(new AppError("timeout", `MCP server "${config.name}" timed out.${lastOutput()}`)), MCP_TIMEOUT_MS);
  signal.addEventListener("abort", onAbort, { once: true });

  function close() {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    try {
      child.kill();
    } catch {
      // ignore
    }
  }

  child.on("error", (err) => failAll(new AppError("engine_error", `Failed to start MCP server "${config.name}": ${err.message}`, { cause: err })));
  child.on("close", (code) => failAll(new AppError("engine_error", `MCP server "${config.name}" exited (code ${code}) before answering.${lastOutput()}`)));
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    if (buffer.length > MAX_LINE_BYTES && buffer.indexOf("\n") < 0) {
      failAll(new AppError("engine_error", `MCP server "${config.name}" sent a line over ${MAX_LINE_BYTES / 1024 / 1024} MB.`));
      return;
    }
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("{")) continue;
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        continue; // ignore non-JSON diagnostic lines
      }
      const env = JsonRpcEnvelope.safeParse(json);
      if (!env.success || typeof env.data.id !== "number") continue; // notifications and stray ids
      const waiter = pending.get(env.data.id);
      if (!waiter) continue;
      pending.delete(env.data.id);
      clearTimeout(waiter.timer);
      waiter.resolve(env.data);
    }
  });

  return {
    request(method, params, probeTimeoutMs) {
      if (failure) return Promise.reject(failure);
      const id = nextId++;
      return new Promise<JsonRpcEnvelope | null>((resolve, reject) => {
        const entry: { resolve: typeof resolve; reject: typeof reject; timer?: NodeJS.Timeout } = { resolve, reject };
        if (probeTimeoutMs !== undefined) {
          entry.timer = setTimeout(() => {
            pending.delete(id);
            resolve(null);
          }, probeTimeoutMs);
        }
        pending.set(id, entry);
        write({ id, method, params });
      });
    },
    notify: (method, params) => write({ method, params }),
    close,
  };
}

async function rpcStdio<T>(
  config: McpServerConfig,
  cachedEra: McpEra | undefined,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<T & { resultType?: string | undefined }>,
  signal: AbortSignal,
): Promise<{ result: T; era: McpEra }> {
  const channel = openStdio(config, signal);
  try {
    // stdio backward compatibility (2026-07-28): probe with server/discover before anything else.
    const era = cachedEra ?? eraFromProbe(config.name, await channel.request("server/discover", withModernMeta({}), MCP_PROBE_TIMEOUT_MS));
    if (era === "modern") {
      return { result: unwrapResult(config.name, method, await channel.request(method, withModernMeta(params)), schema), era };
    }
    unwrapResult(config.name, "initialize", await channel.request("initialize", initializeParams()), InitializeResult);
    channel.notify("notifications/initialized", {});
    return { result: unwrapResult(config.name, method, await channel.request(method, params), schema), era };
  } finally {
    channel.close();
  }
}

async function rpc<T>(
  config: McpServerConfig,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<T & { resultType?: string | undefined }>,
  signal: AbortSignal,
): Promise<T> {
  const key = mcpLaunchHash(config);
  try {
    if (config.transport === "http" && config.url) {
      const era = eraCache.get(key) ?? (await probeHttpEra(config, assertSafeMcpUrl(config.url), signal));
      eraCache.set(key, era);
      return await rpcHttp(config, era, method, params, schema, signal);
    }
    const { result, era } = await rpcStdio(config, eraCache.get(key), method, params, schema, signal);
    eraCache.set(key, era);
    return result;
  } catch (err) {
    eraCache.delete(key); // re-probe next time: the cached assumption may be what failed
    throw err;
  }
}

/** Which era a server was last found to speak (undefined until it answered once). */
export function cachedMcpEra(config: McpServerConfig): McpEra | undefined {
  return eraCache.get(mcpLaunchHash(config));
}

// ---------------------------------------------------------------------------------------------------------------
// Assay Marks and discovery

/** Without a recorder, enforce against the mark the config carries: changed or different from the pinned mark. */
function quarantinedByPinned(mark: McpServerMark | null, observed: McpObservation): boolean {
  if (!mark) return false;
  return mark.state === "changed" || mark.launchHash !== observed.launchHash || mark.toolsHash !== observed.toolsHash;
}

/**
 * Lists every enabled server's tools, in a deterministic order (servers as given, tools by name). Each check is
 * compared with the server's Assay Mark: the first one pins it (recorded through `marks`), and a server whose
 * launch or tools differ from the pinned mark is quarantined, so none of its tools are returned. A server whose
 * launch changed is not started at all.
 */
export async function discoverMcpTools(
  servers: readonly McpServerConfig[],
  signal: AbortSignal,
  log?: Logger,
  marks?: McpMarkRecorder,
): Promise<McpToolInfo[]> {
  const enabled = servers.filter((s) => s.enabled);
  const discovered: McpToolInfo[] = [];
  for (const srv of enabled) {
    try {
      const launchHash = mcpLaunchHash(srv);
      if (srv.mark && srv.mark.launchHash !== launchHash) {
        const mark = marks?.recordMcpObservation(srv.id, { launchHash, toolsHash: null, tools: null });
        log?.warn("mcp_mark_changed", { server: srv.name, launchChanged: true, diff: mark?.pending?.diff });
        continue;
      }
      const res = await rpc(srv, "tools/list", {}, ToolsListResult, signal);
      const tools = res.tools
        .map((t) => ({ name: t.name, description: t.description ?? "", parameters: t.inputSchema ?? { type: "object", properties: {} } }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      const observed: McpObservation = { launchHash, ...mcpToolsFingerprint(tools) };
      const mark = marks ? marks.recordMcpObservation(srv.id, observed) : srv.mark;
      if (marks ? mark?.state === "changed" : quarantinedByPinned(srv.mark, observed)) {
        log?.warn("mcp_mark_changed", { server: srv.name, diff: mark?.pending?.diff });
        continue;
      }
      for (const t of tools) {
        discovered.push({ serverId: srv.id, serverName: srv.name, qualifiedName: qualifyMcpToolName(srv.name, t.name), ...t });
      }
    } catch (err) {
      // Unreachable MCP servers are skipped so local tasks still proceed, but say which one and why:
      // otherwise "why doesn't the agent use my MCP tool?" has no answer.
      if (!signal.aborted) log?.warn("mcp_discovery_failed", { server: srv.name, transport: srv.transport, err });
    }
  }
  return discovered;
}

export async function callMcpTool(
  server: McpServerConfig,
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
): Promise<string> {
  if (server.mark && (server.mark.state === "changed" || server.mark.launchHash !== mcpLaunchHash(server))) {
    throw new AppError("forbidden", `MCP server "${server.name}" changed since you approved it. Review it under Project folders > Extra tools first.`);
  }
  const res = await rpc(server, "tools/call", { name: toolName, arguments: args }, ToolCallResult, signal);
  let text = (res.content ?? [])
    .map((c) => c.text ?? JSON.stringify(c))
    .join("\n")
    .trim();
  if (!text && res.structuredContent !== undefined) text = JSON.stringify(res.structuredContent);
  if (res.isError) throw new AppError("engine_error", text || `MCP tool ${toolName} reported an error.`);
  return truncate(text || "(empty MCP response)");
}
