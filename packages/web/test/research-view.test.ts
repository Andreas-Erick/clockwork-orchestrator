import { describe, expect, it } from "vitest";
import type { ResearchCandidate } from "@co/core";
import { defaultPicks, pagesToRead, reportSources, reportTitle } from "../src/lib/research-view.ts";

const cand = (url: string, step: number): ResearchCandidate => ({ title: url, url: `https://example.org/${url}`, snippet: "", year: null, authors: [], venue: null, step });

describe("research source picks", () => {
  it("uses every source and opens the first one of each search, at most six", () => {
    const found = [cand("a", 0), cand("b", 0), cand("c", 1)];
    const picks = defaultPicks(found);
    expect([...picks.values()]).toEqual([{ use: true, read: true }, { use: true, read: false }, { use: true, read: true }]);
    expect(pagesToRead(picks)).toBe(2);
    // One page per search: five searches open five pages.
    expect(pagesToRead(defaultPicks([0, 1, 2, 3, 4].map((s) => cand(`x${s}`, s))))).toBe(5);
  });

  it("sends only used sources, in the order found, with the read choice", () => {
    const found = [cand("a", 0), cand("b", 0)];
    const picks = new Map([
      [found[0]!.url, { use: false, read: false }],
      [found[1]!.url, { use: true, read: true }],
    ]);
    expect(reportSources(found, picks)).toEqual([{ ...found[1]!, read: true }]);
  });

  it("titles a saved report from its heading", () => {
    expect(reportTitle("intro\n# Chunked reading\n\ntext", "fallback")).toBe("Chunked reading");
    expect(reportTitle("no heading", "Does it help?")).toBe("Does it help?");
  });
});
