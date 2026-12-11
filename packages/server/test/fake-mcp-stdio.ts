/**
 * A real stdio MCP server for tests: `node fake-mcp-stdio.ts <modern|legacy> <tools.json> <log.jsonl>`.
 * - modern: the stateless 2026-07-28 revision (server/discover, per-request `_meta`, `resultType`, no `initialize`).
 * - legacy: the 2025-11-25 handshake; anything before `initialize` gets an implementation-defined error.
 * Tools are re-read from tools.json on every tools/list, so a test can change them between checks. Every received
 * message is appended to log.jsonl so tests can assert the exact negotiation.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [mode, toolsFile, logFile] = process.argv.slice(2) as [string, string, string];
const MODERN = "2026-07-28";
let initialized = false;

interface Msg {
  id?: number | string;
  method: string;
  params?: { _meta?: Record<string, unknown>; name?: string; arguments?: Record<string, unknown> };
}

const send = (msg: Record<string, unknown>) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const tools = () => JSON.parse(readFileSync(toolsFile, "utf8")) as unknown[];

function modern(msg: Msg) {
  const version = msg.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
  if (version !== MODERN) {
    return send({ id: msg.id, error: { code: -32022, message: "Unsupported protocol version", data: { supported: [MODERN], requested: version ?? null } } });
  }
  switch (msg.method) {
    case "server/discover":
      return send({
        id: msg.id,
        result: { resultType: "complete", supportedVersions: [MODERN], capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private", _meta: { "io.modelcontextprotocol/serverInfo": { name: "fake", version: "1" } } },
      });
    case "tools/list":
      return send({ id: msg.id, result: { resultType: "complete", tools: tools(), ttlMs: 0, cacheScope: "private" } });
    case "tools/call":
      if (msg.params?.name === "needs_input") {
        return send({ id: msg.id, result: { resultType: "input_required", inputRequests: { a: { method: "elicitation/create", params: {} } } } });
      }
      // structuredContent may be any JSON value since 2026-07-28: here an array, with no text content.
      return send({ id: msg.id, result: { resultType: "complete", content: [], structuredContent: [msg.params?.arguments?.["n"], "ok"] } });
    default:
      return send({ id: msg.id, error: { code: -32601, message: "Method not found" } });
  }
}

function legacy(msg: Msg) {
  if (msg.method === "initialize") {
    initialized = true;
    return send({ id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } } });
  }
  if (msg.id === undefined) return; // notifications
  if (!initialized) return send({ id: msg.id, error: { code: -32002, message: "Server not initialized" } });
  if (msg.method === "tools/list") return send({ id: msg.id, result: { tools: tools() } });
  if (msg.method === "tools/call") return send({ id: msg.id, result: { content: [{ type: "text", text: `legacy:${JSON.stringify(msg.params?.arguments)}` }] } });
  return send({ id: msg.id, error: { code: -32601, message: "Method not found" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line) as Msg;
  appendFileSync(logFile, JSON.stringify({ method: msg.method, meta: msg.params?._meta ?? null }) + "\n");
  if (mode === "modern") modern(msg);
  else legacy(msg);
});
