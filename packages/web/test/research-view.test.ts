import { describe, expect, it } from "vitest";
import type { ResearchCandidate } from "@co/core";
import { gapSteps, mergeGathered, mergePicks, defaultPicks, pagesToRead, reportSources, reportTitle } from "../src/lib/research-view.ts";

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

describe("the second search round", () => {
  const cand = (url: string, step: number) => ({ title: url, url, snippet: "", year: null, authors: [], venue: null, step });
  const steps = [
    { question: "one?", query: "a", source: "scholar" as const },
    { question: "two?", query: "b", source: "scholar" as const },
  ];

  it("sends only the new queries, in their part's place", () => {
    expect(gapSteps(steps, [{ step: 1, status: "not", query: "new", source: "arxiv" }])).toEqual([
      { question: "one?", query: null, source: "scholar" },
      { question: "two?", query: "new", source: "arxiv" },
    ]);
  });

  it("adds new sources without touching the user's ticks or the page limit", () => {
    const first = { candidates: [cand("u1", 0)], passages: [], problems: ["p"] };
    const second = { candidates: [cand("u1", 1), cand("u2", 1)], passages: [], problems: [] };
    expect(mergeGathered(first, second).candidates.map((c) => c.url)).toEqual(["u1", "u2"]);
    const full = new Map(["a", "b", "c", "d", "e", "f"].map((u) => [u, { use: true, read: true }] as const));
    expect(mergePicks(full, [cand("u2", 1)]).get("u2")).toEqual({ use: true, read: false });
    const unticked = new Map([["u1", { use: false, read: false }]]);
    const merged = mergePicks(unticked, [cand("u1", 1), cand("u2", 1)]);
    expect([merged.get("u1"), merged.get("u2")]).toEqual([{ use: false, read: false }, { use: true, read: true }]);
  });
});
