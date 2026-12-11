import { createHash } from "node:crypto";
import { z } from "zod";
import type { McpMarkDiff, McpServerConfig, McpServerMark } from "@co/core";

/**
 * Assay Marks (flagship research 5.3 / 6.5): a supply-chain fingerprint per MCP server, so a server that quietly
 * changes how it launches or what its tools claim to do ("rug pull", OWASP LLM04 / ASI04) is quarantined until reviewed.
 */

export const McpToolDigest = z.strictObject({ name: z.string(), hash: z.string() });
export type McpToolDigest = z.infer<typeof McpToolDigest>;

/** What one check saw. `tools` is null when the launch changed, so the server was deliberately not started. */
export interface McpObservation {
  readonly launchHash: string;
  readonly toolsHash: string | null;
  readonly tools: readonly McpToolDigest[] | null;
}

/** Persists observations against the pinned mark (TaskStore implements it). */
export interface McpMarkRecorder {
  recordMcpObservation(serverId: string, observed: McpObservation): McpServerMark;
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** JSON with object keys sorted at every depth, so key order in a schema never changes a hash. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** sha256 over everything that decides what runs: transport, command, every argument, URL. */
export function mcpLaunchHash(server: Pick<McpServerConfig, "transport" | "command" | "args" | "url">): string {
  return sha256(canonicalJson({ transport: server.transport, command: server.command, args: server.args, url: server.url }));
}

/** Per-tool digests (name + description + JSON parameters), sorted by name, plus one hash over the whole list. */
export function mcpToolsFingerprint(tools: readonly { name: string; description: string; parameters: Record<string, unknown> }[]): {
  toolsHash: string;
  tools: McpToolDigest[];
} {
  const digests = tools
    .map((t) => ({ name: t.name, hash: sha256(canonicalJson([t.name, t.description, t.parameters])) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  return { toolsHash: sha256(canonicalJson(digests)), tools: digests };
}

/** Null when the observation matches the pinned mark; otherwise what changed, by tool name. */
export function diffMcpMark(
  pinned: { launchHash: string; toolsHash: string; tools: readonly McpToolDigest[] },
  observed: McpObservation,
): McpMarkDiff | null {
  const launchChanged = observed.launchHash !== pinned.launchHash;
  if (observed.tools === null || observed.toolsHash === null) {
    return launchChanged ? { launchChanged, added: [], removed: [], changed: [] } : null;
  }
  if (!launchChanged && observed.toolsHash === pinned.toolsHash) return null;
  const before = new Map(pinned.tools.map((t) => [t.name, t.hash]));
  const after = new Map(observed.tools.map((t) => [t.name, t.hash]));
  const added = [...after.keys()].filter((n) => !before.has(n)).sort();
  const removed = [...before.keys()].filter((n) => !after.has(n)).sort();
  const changed = [...after.entries()].filter(([n, h]) => before.has(n) && before.get(n) !== h).map(([n]) => n).sort();
  return { launchChanged, added, removed, changed };
}
