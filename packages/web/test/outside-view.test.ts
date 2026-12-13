import { describe, expect, it } from "vitest";
import { outsideSummary } from "../src/lib/outside-view.ts";

const none = { emails: [], mailSearches: 0, pages: [], webSearches: 0, mcpTools: [] };

describe("outside-content note on the Approval Gate", () => {
  it("names what was read, in plain words, and lists each item", () => {
    const s = outsideSummary({ ...none, emails: [{ from: "Alice", subject: "Lunch" }, { from: "Bob", subject: "" }], pages: ["https://example.org/a"] });
    expect(s.headline).toBe(
      "Before this, the run read 2 emails and 1 web page that other people wrote. Check that this action is what you asked for, not something that text asked for.",
    );
    expect(s.items).toEqual(["Email from Alice: Lunch", "Email from Bob: (no subject)", "Page https://example.org/a"]);
  });

  it("falls back to search results when nothing was opened in full", () => {
    expect(outsideSummary({ ...none, mailSearches: 1, webSearches: 2, mcpTools: ["db · query"] }).headline).toMatch(
      /^Before this, the run read mail search results, web search results and output from 1 MCP tool that/,
    );
  });
});
