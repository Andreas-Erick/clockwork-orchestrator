import { describe, expect, it } from "vitest";
import { isReplyOnScreen } from "../src/lib/reply-target.ts";

describe("isReplyOnScreen", () => {
  it("lets a reply update the conversation it belongs to", () => {
    expect(isReplyOnScreen("A", "A", null)).toBe(true);
    expect(isReplyOnScreen(null, null, null)).toBe(true); // first message, conversation not created yet
  });

  it("keeps updating a just-created conversation before the view catches up", () => {
    expect(isReplyOnScreen(null, "C", "C")).toBe(true);
  });

  it("drops a reply's events once the user switched away (the cross-conversation bleed)", () => {
    expect(isReplyOnScreen("B", "A", null)).toBe(false); // opened another conversation mid-stream
    expect(isReplyOnScreen(null, "A", null)).toBe(false); // clicked "New conversation" mid-stream
    expect(isReplyOnScreen("B", "C", "C")).toBe(false);
  });
});
