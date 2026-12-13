import { describe, expect, it } from "vitest";
import { outsideContentBefore, type ToolCallRecord, type ToolPreview } from "../src/delegation.ts";

let n = 0;
function call(name: string, status: ToolCallRecord["status"], preview: ToolPreview = { kind: "none" }, args: Record<string, unknown> = {}): ToolCallRecord {
  n++;
  return {
    id: `call-${n}`,
    taskId: "task-1",
    subtaskId: "sub-1",
    name,
    args,
    mutating: false,
    status,
    preview,
    output: null,
    denyReason: null,
    createdAt: new Date(Date.UTC(2026, 11, 13, 9, 0, n)).toISOString(),
    decidedAt: null,
  } as ToolCallRecord;
}

const email = (id: string, from: string, subject: string) =>
  call("gmail_read", "done", { kind: "email_read", account: "me@example.com", query: null, messages: [{ id, from, subject }] }, { id });

describe("outsideContentBefore", () => {
  it("is null for a run that only touched the user's own files", () => {
    const calls = [call("fs_read", "done"), call("fs_edit", "pending_approval")];
    expect(outsideContentBefore(calls, calls[1]!.id)).toBeNull();
  });

  it("lists emails, pages and MCP output read before the action, once each, and ignores later or unfinished calls", () => {
    const calls = [
      call("gmail_search", "done"),
      email("m1", "Alice <alice@example.com>", "Lunch"),
      email("m1", "Alice <alice@example.com>", "Lunch"),
      call("web_read", "done", { kind: "web", action: "read", source: null, query: null, url: "https://example.org/a" }),
      call("web_read", "denied", { kind: "web", action: "read", source: null, query: null, url: "https://example.org/denied" }),
      call("mcp__db__query", "done", { kind: "mcp", server: "db", tool: "query", argsJson: "{}" }),
      call("gmail_draft", "pending_approval"),
      email("m9", "Later <later@example.com>", "After"),
    ];
    expect(outsideContentBefore(calls, calls[6]!.id)).toEqual({
      emails: [{ from: "Alice <alice@example.com>", subject: "Lunch" }],
      mailSearches: 1,
      pages: ["https://example.org/a"],
      webSearches: 0,
      mcpTools: ["db · query"],
    });
  });

  it("counts web searches, which alone are only search results", () => {
    const calls = [call("web_search", "done"), call("web_search", "done"), call("fs_write", "pending_approval")];
    expect(outsideContentBefore(calls, calls[2]!.id)).toMatchObject({ webSearches: 2, pages: [], emails: [] });
  });
});
