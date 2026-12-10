import { describe, expect, it } from "vitest";
import { matchesQuery } from "../src/lib/history-search.ts";

describe("conversation search", () => {
  it.each([
    ["Landlord heating email", "email landlord", true], // any word order
    ["Café menu ideas", "cafe", true], // accents ignored
    ["Split the dinner bill", "BILL", true], // case ignored
    ["Anything", "   ", true], // blank query shows everything
    ["Split the dinner bill", "lunch bill", false], // every word must match
  ])("%s / %s -> %s", (title, query, expected) => {
    expect(matchesQuery(title, query)).toBe(expected);
  });
});
