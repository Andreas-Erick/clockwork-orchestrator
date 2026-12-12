import { describe, expect, it } from "vitest";
import { draftEditProblem, labelEditProblem, recipientsOf, splitList, webEditProblem } from "../src/lib/gate-edit.ts";

describe("approval-card edits (code-breaker CB-A3)", () => {
  it("reads recipients the way people type them", () => {
    expect(recipientsOf("a@x.com; b@y.com\nc@z.com")).toEqual(["a@x.com", "b@y.com", "c@z.com"]);
    expect(recipientsOf("Alice <alice@x.com>, bob@y.com")).toEqual(["alice@x.com", "bob@y.com"]);
    expect(recipientsOf(" , ;")).toEqual([]);
  });

  it("refuses a draft the server would reject, saying which address is wrong", () => {
    expect(draftEditProblem([], [])).toBe("Keep at least one recipient, or choose Deny.");
    expect(draftEditProblem(["alice"], [])).toBe('"alice" isn\'t an email address. Separate addresses with commas.');
    expect(draftEditProblem(["a@x.com"], ["not an address"])).toBe('"not an address" isn\'t an email address. Separate addresses with commas.');
    expect(draftEditProblem(["a@x.com"], ["b@y.com"])).toBeNull();
  });

  it("refuses a label change that changes nothing, or drops every email", () => {
    expect(labelEditProblem(0, ["Done"], [])).toBe("Keep at least one email, or choose Deny.");
    expect(labelEditProblem(2, splitList(" , "), splitList(""))).toBe("Add or remove at least one label, or choose Deny.");
    expect(labelEditProblem(2, ["Needs reply"], [])).toBeNull();
  });

  it("refuses a search under 2 characters and an address that isn't a full web address", () => {
    expect(webEditProblem("search", "a")).toBe("Search for at least 2 characters, or choose Deny.");
    expect(webEditProblem("read", "example.com/paper")).toBe("Use a full web address starting with https://, or choose Deny.");
    expect(webEditProblem("read", "ftp://example.com/x")).toBe("Use a full web address starting with https://, or choose Deny.");
    expect(webEditProblem("read", "https://example.com/paper")).toBeNull();
    expect(webEditProblem("search", "chunked reading")).toBeNull();
  });
});
