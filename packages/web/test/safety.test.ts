import { describe, expect, it } from "vitest";
import { gateShortcut, type GateKeyEvent } from "../src/lib/gate-keys.ts";
import { safeHref } from "../src/lib/safe-href.ts";
import { drainSseFrames, parseJsonFrames } from "../src/lib/sse.ts";

describe("safeHref (links in model output)", () => {
  it.each(["javascript:alert(1)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "file:///C:/Windows/win.ini", "ms-msdt:x", "not a url", ""])("blocks %j", (raw) => {
    expect(safeHref(raw)).toBeNull();
  });
  it.each([
    ["https://ollama.com/library", "https://ollama.com/library"],
    ["http://example.com", "http://example.com/"],
    ["mailto:me@example.com", "mailto:me@example.com"],
  ])("allows %j", (raw, expected) => {
    expect(safeHref(raw)).toBe(expected);
  });
});

describe("drainSseFrames", () => {
  it("returns complete frames and keeps the unfinished remainder", () => {
    expect(drainSseFrames('data: {"a":1}\n\ndata: {"b"')).toEqual({ data: ['{"a":1}'], rest: 'data: {"b"' });
  });

  it("reassembles a frame split at every possible chunk boundary", () => {
    const stream = 'data: {"type":"text","delta":"hi"}\n\n: keep-alive\n\ndata: {"type":"done"}\n\n';
    for (let cut = 0; cut <= stream.length; cut++) {
      const first = drainSseFrames(stream.slice(0, cut));
      const second = drainSseFrames(first.rest + stream.slice(cut));
      expect([...first.data, ...second.data], `cut at ${cut}`).toEqual(['{"type":"text","delta":"hi"}', '{"type":"done"}']);
      expect(second.rest).toBe("");
    }
  });

  it("accepts CRLF line endings and multi-line data", () => {
    expect(drainSseFrames("data: a\r\ndata: b\r\n\r\n").data).toEqual(["a\nb"]);
  });

  it("skips malformed JSON frames without dropping the valid ones", () => {
    expect(parseJsonFrames(['{"ok":1}', "{broken", '{"ok":2}'])).toEqual([{ ok: 1 }, { ok: 2 }]);
  });
});

describe("approval card shortcuts", () => {
  const key = (k: string, over: Partial<GateKeyEvent> = {}): GateKeyEvent => ({ key: k, ctrlKey: false, metaKey: false, altKey: false, targetTag: "SECTION", targetEditable: false, ...over });

  it.each([
    ["a", "approve"],
    ["A", "approve"],
    ["d", "deny"],
    ["D", "deny"],
    ["x", null],
  ] as const)("%s on the focused card -> %s", (k, expected) => {
    expect(gateShortcut(key(k))).toBe(expected);
  });

  it.each([
    ["typing in the deny-reason box", key("a", { targetTag: "INPUT" })],
    ["typing in a textarea", key("a", { targetTag: "textarea" })],
    ["typing in a contenteditable", key("a", { targetEditable: true })],
    ["Ctrl+A (select all)", key("a", { ctrlKey: true })],
    ["Alt+D", key("d", { altKey: true })],
  ])("never fires while %s", (_name, event) => {
    expect(gateShortcut(event)).toBeNull();
  });
});

describe("formatRelative with bad input", () => {
  it("renders a dash instead of throwing (Intl.RelativeTimeFormat rejects NaN)", async () => {
    const { formatRelative } = await import("../src/lib/format.ts");
    expect(formatRelative("not a date")).toBe("—");
    expect(formatRelative("")).toBe("—");
  });
});
