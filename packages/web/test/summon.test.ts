import { describe, expect, it } from "vitest";
import { hotkeyKeys, startsNewChat } from "../src/lib/summon.ts";

const now = Date.UTC(2026, 11, 22, 12, 0);
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

describe("the global shortcut", () => {
  it.each([
    ["an hour-old chat", { updatedAt: ago(61), typed: "", replying: false }, true],
    ["a recent chat", { updatedAt: ago(59), typed: "", replying: false }, false],
    ["no chat open", { updatedAt: null, typed: "", replying: false }, false],
    ["a half-typed message", { updatedAt: ago(500), typed: "dear", replying: false }, false],
    ["a reply being written", { updatedAt: ago(500), typed: "", replying: true }, false],
  ])("%s -> starts a new chat: %s", (_name, state, expected) => {
    expect(startsNewChat({ ...state, now })).toBe(expected);
  });
  it("is shown as keys", () => expect(hotkeyKeys("Control+Shift+Space")).toEqual(["Ctrl", "Shift", "Space"]));
});
