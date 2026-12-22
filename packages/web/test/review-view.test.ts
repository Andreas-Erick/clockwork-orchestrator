import { describe, expect, it } from "vitest";
import { ReviewRun } from "@co/core";
import { draftsOf, labelDecision, labelGroups, leftAlone, reviewLine } from "../src/lib/review-view.ts";

const uuid = (n: number) => `6f1f7f1e-0000-4000-8000-${String(n).padStart(12, "0")}`;
const call = (n: number, name: string, args: object, preview: object) => ({
  id: uuid(n), taskId: uuid(99), subtaskId: uuid(98), name, args, mutating: true, status: "set_aside", preview, output: null, denyReason: null, createdAt: "2026-12-22T08:01:00.000Z", decidedAt: null,
});
const labels = (n: number, ids: string[], change: { add?: string[]; remove?: string[]; created?: string[] }, account = "me@example.com") =>
  call(n, "gmail_label", { ids, ...change }, { kind: "email_labels", account, add: change.add ?? [], remove: change.remove ?? [], created: change.created ?? [], messages: ids.map((id) => ({ id, from: `${id}@example.com`, subject: id })) });
const draft = call(5, "gmail_draft", {}, { kind: "email_draft", account: "me@example.com", to: ["a@example.com"], cc: [], subject: "Re: x", body: "Hi", inReplyTo: null, newRecipients: [] });
const email = (id: string) => ({ account: "me@example.com", id, from: "x", subject: id, date: "2026-12-22 07:00" });

const at = new Date(2026, 11, 22, 8, 5);
const run = ReviewRun.parse({
  task: { id: uuid(99), goal: "Sort my inbox", state: "done", updatedAt: at.toISOString(), toReview: 5 },
  error: null,
  items: [labels(1, ["a", "b"], { remove: ["INBOX"], add: ["Receipts"], created: ["Receipts"] }), labels(2, ["c"], { add: ["Receipts"], remove: ["INBOX"] }), labels(3, ["d"], { remove: ["UNREAD"] }), labels(4, ["e"], { remove: ["UNREAD"] }, "work@example.com"), draft],
  emails: ["a", "b", "c", "d", "e", "f"].map(email),
  handled: ["a", "b", "c", "d", "e"],
  outside: {},
});

describe("the review of a scheduled run", () => {
  it("groups the same change in the same mailbox, however the model ordered it", () => {
    expect(labelGroups(run.items).map((g) => [g.change, g.account, g.items.length])).toEqual([
      ["Add Receipts (new label), archive", "me@example.com", 2],
      ["Mark as read", "me@example.com", 1],
      ["Mark as read", "work@example.com", 1],
    ]);
    expect(draftsOf(run.items).map((d) => d.id)).toEqual([uuid(5)]);
  });

  it("approves plainly when everything is ticked, and takes out only the unticked emails", () => {
    const [first, second] = labelGroups(run.items)[0]!.items;
    expect(labelDecision(first!, new Set())).toEqual({ decision: "approve" });
    const unticked = new Set([`${uuid(1)}:b`, `${uuid(2)}:c`]);
    expect(labelDecision(first!, unticked)).toEqual({ decision: "edit", args: { ...first!.args, ids: ["a"] } });
    expect(labelDecision(second!, unticked)).toEqual({ decision: "deny" });
  });

  it("names the emails nothing was proposed for, and counts what is ready", () => {
    expect(leftAlone(run).map((m) => m.id)).toEqual(["f"]);
    expect(reviewLine(run, new Date(2026, 11, 22, 9, 0))).toBe("This morning: 6 emails looked at, label changes for 5 emails and 1 draft ready for you.");
    expect(reviewLine(run, new Date(2026, 11, 23, 7, 0))).toMatch(/^Yesterday: /);
    expect(reviewLine(run, new Date(2026, 11, 28, 7, 0))).toMatch(/^Tuesday.*22 December: /);
  });
});
