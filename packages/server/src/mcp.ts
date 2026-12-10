import { spawn } from "node:child_process";
import { z } from "zod";
import { AppError, type McpServerConfig, type McpToolInfo, type ToolSpec } from "@co/core";
import { MAX_LINE_BYTES, readTextCapped } from "@co/providers";
import type { Logger } from "./log.ts";
import { scrubbedEnv, truncate } from "./tools.ts";

/**
 * Pluggable Model Context Protocol (MCP) Client & Tool Router ([MS] p.22, 26–27; research G4, G12):
 * - Supports stdio and Streamable HTTP (MCP-Protocol-Version: 2025-11-25).
 * - Blocks cloud metadata IP 169.254.169.254 on HTTP MCP endpoints ([MS] p.27).
 * - Sends explicit `notifications/cancelled` when aborted (research G4).
 * - Dynamic Tool Router narrows tool catalogs >12 items down to top relevant schemas per turn,
 *   preventing multiplicative multi-step tool failure (0.90^5 = 59%, [MS] p.26).
 */

const MCP_PROTOCOL_VERSION = "2025-11-25";
const MCP_TIMEOUT_MS = 30_000;
export const TOOL_ROUTER_THRESHOLD = 12;
export const ROUTED_MCP_TOOL_CAP = 6;

const JsonRpcToolsList = z.looseObject({
  result: z
    .looseObject({
      tools: z.array(
        z.looseObject({
          name: z.string().min(1).max(64),
          description: z.string().optional(),
          inputSchema: z.record(z.string(), z.unknown()).optional(),
        }),
      ),
    })
    .optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
});

const JsonRpcToolCall = z.looseObject({
  result: z
    .looseObject({
      content: z.array(z.looseObject({ type: z.string().optional(), text: z.string().optional() })).optional(),
      isError: z.boolean().optional(),
    })
    .optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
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

async function rpcHttp<T>(
  serverUrl: string,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  const safeUrl = assertSafeMcpUrl(serverUrl);
  const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const callSignal = AbortSignal.any([signal, AbortSignal.timeout(MCP_TIMEOUT_MS)]);

  const onAbort = () => {
    // MCP 2025-11-25 spec: send explicit CancelledNotification on Streamable HTTP.
    void fetch(safeUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: reqId, reason: "Cancelled by user" },
      }),
    }).catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await fetch(safeUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params }),
      signal: callSignal,
    });
    if (!res.ok) throw new AppError("engine_error", `MCP server answered with HTTP ${res.status}.`);
    const { text, truncated } = await readTextCapped(res, MAX_LINE_BYTES);
    if (truncated) throw new AppError("engine_error", `MCP server answered with more than ${MAX_LINE_BYTES / 1024 / 1024} MB.`);
    const jsonLine =
      text
        .split(/\r?\n/)
        .find((l) => l.startsWith("data: "))
        ?.slice(6) ?? text;
    const parsed = schema.safeParse(JSON.parse(jsonLine));
    if (!parsed.success) throw new AppError("engine_error", "MCP server returned an invalid JSON-RPC payload.");
    return parsed.data;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function rpcStdio<T>(
  config: McpServerConfig,
  method: string,
  params: Record<string, unknown>,
  schema: z.ZodType<T>,
  signal: AbortSignal,
): Promise<T> {
  if (!config.command) throw new AppError("validation_failed", `MCP server "${config.name}" has no command configured.`);
  return new Promise<T>((resolve, reject) => {
    const child = spawn(config.command!, config.args, {
      shell: false,
      env: scrubbedEnv(process.env),
      windowsHide: true,
    });

    // Drain stderr: an undrained pipe fills and blocks a chatty server (npx install output, Python warnings)
    // until the timeout, and its last words are the only clue to why it failed.
    let stderrTail = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d: string) => {
      stderrTail = (stderrTail + d).slice(-2_000);
    });
    const lastOutput = () => (stderrTail.trim() ? ` Last output: ${stderrTail.trim().slice(-500)}` : "");

    const reqId = 2;
    let settled = false;
    let buffer = "";

    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      try {
        child.kill();
      } catch {
        // ignore
      }
    };

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      try {
        child.stdin.write(
          JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: reqId, reason: "Aborted" } }) + "\n",
        );
      } catch {
        // ignore
      }
      finishErr(new AppError("aborted", "MCP call cancelled."));
    };

    const timer = setTimeout(() => finishErr(new AppError("timeout", `MCP server "${config.name}" timed out.${lastOutput()}`)), MCP_TIMEOUT_MS);
    signal.addEventListener("abort", onAbort, { once: true });

    child.on("error", (err) => finishErr(new AppError("engine_error", `Failed to start MCP server "${config.name}": ${err.message}`, { cause: err })));
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > MAX_LINE_BYTES && buffer.indexOf("\n") < 0) {
        finishErr(new AppError("engine_error", `MCP server "${config.name}" sent a line over ${MAX_LINE_BYTES / 1024 / 1024} MB.`));
        return;
      }
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        try {
          const msg = JSON.parse(line) as { id?: unknown };
          if (msg.id === 1) {
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }) + "\n");
            child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: reqId, method, params }) + "\n");
          } else if (msg.id === reqId) {
            const parsed = schema.safeParse(msg);
            if (!parsed.success) {
              finishErr(new AppError("engine_error", `MCP server "${config.name}" sent unexpected response.`));
            } else if (!settled) {
              settled = true;
              cleanup();
              resolve(parsed.data);
            }
          }
        } catch {
          // ignore non-JSON diagnostic lines
        }
      }
    });

    child.on("close", (code) => {
      if (!settled) finishErr(new AppError("engine_error", `MCP server "${config.name}" exited (code ${code}) before answering.${lastOutput()}`));
    });

    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "Clockwork Orchestrator", version: "0.2.0" },
        },
      }) + "\n",
    );
  });
}

export async function discoverMcpTools(servers: readonly McpServerConfig[], signal: AbortSignal, log?: Logger): Promise<McpToolInfo[]> {
  const enabled = servers.filter((s) => s.enabled);
  const discovered: McpToolInfo[] = [];
  for (const srv of enabled) {
    try {
      const res =
        srv.transport === "http" && srv.url
          ? await rpcHttp(srv.url, "tools/list", {}, JsonRpcToolsList, signal)
          : await rpcStdio(srv, "tools/list", {}, JsonRpcToolsList, signal);
      for (const t of res.result?.tools ?? []) {
        discovered.push({
          serverId: srv.id,
          serverName: srv.name,
          qualifiedName: qualifyMcpToolName(srv.name, t.name),
          name: t.name,
          description: t.description ?? "",
          parameters: t.inputSchema ?? { type: "object", properties: {} },
        });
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
  const res =
    server.transport === "http" && server.url
      ? await rpcHttp(server.url, "tools/call", { name: toolName, arguments: args }, JsonRpcToolCall, signal)
      : await rpcStdio(server, "tools/call", { name: toolName, arguments: args }, JsonRpcToolCall, signal);
  if (res.error?.message) throw new AppError("engine_error", `MCP ${server.name}/${toolName}: ${res.error.message}`);
  const text = (res.result?.content ?? [])
    .map((c) => c.text ?? JSON.stringify(c))
    .join("\n")
    .trim();
  if (res.result?.isError) throw new AppError("engine_error", text || `MCP tool ${toolName} reported an error.`);
  return truncate(text || "(empty MCP response)");
}
