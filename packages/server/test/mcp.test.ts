import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { McpServerConfig } from "@co/core";
import { createLogger } from "../src/log.ts";
import { discoverMcpTools } from "../src/mcp.ts";

/** A real stdio MCP "server": a node one-liner, so the test exercises the actual spawn and pipes. */
const nodeServer = (name: string, script: string): McpServerConfig => ({
  id: randomUUID(),
  name,
  transport: "stdio",
  command: process.execPath,
  args: ["-e", script],
  url: null,
  enabled: true,
  createdAt: new Date().toISOString(),
});

function capture() {
  const lines: { level: string; event: string; context?: { server?: string; err?: { message?: string } } }[] = [];
  return { lines, log: createLogger({ level: "info", domain: "t", write: (l) => lines.push(JSON.parse(l)) }) };
}

describe("MCP discovery diagnostics", () => {
  it("logs which server failed and its last stderr output, instead of silently dropping its tools", async () => {
    const { lines, log } = capture();
    const crashing = nodeServer("repo-tools", "process.stderr.write('Error: Cannot find module \\'mcp-sdk\\'\\n'); process.exit(3)");
    await expect(discoverMcpTools([crashing], new AbortController().signal, log)).resolves.toEqual([]);

    const failure = lines.find((l) => l.event === "mcp_discovery_failed");
    expect(failure).toMatchObject({ level: "WARN", context: { server: "repo-tools" } });
    expect(failure?.context?.err?.message).toMatch(/exited \(code 3\) before answering\. Last output: Error: Cannot find module 'mcp-sdk'/);
  });

  it("drains a chatty server's stderr so it can't block on a full pipe", async () => {
    // ~1 MB of warnings before exiting: far beyond an OS pipe buffer. Undrained, the write would block until the 30 s timeout.
    const chatty = nodeServer("chatty", "const l = 'warn: deprecated option\\n'.repeat(1000); for (let i = 0; i < 40; i++) process.stderr.write(l); process.exit(0)");
    const { lines, log } = capture();
    const started = Date.now();
    await discoverMcpTools([chatty], new AbortController().signal, log);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(lines.find((l) => l.event === "mcp_discovery_failed")?.context?.err?.message).toMatch(/code 0.*Last output: .*deprecated option/s);
  });
});
