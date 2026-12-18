import { MAX_PAGES_TO_READ, type ReportSource, type ResearchCandidate, type ResearchGap, type ResearchGathered, type ResearchReportBody, type ResearchStep } from "@co/core";

export interface SourcePick {
  readonly use: boolean;
  /** Open and read the page in full (it sends the address); otherwise only the abstract is used. */
  readonly read: boolean;
}

/** Every found source is used by its abstract; the first result of each search is opened, up to the page limit. */
export function defaultPicks(candidates: readonly ResearchCandidate[]): ReadonlyMap<string, SourcePick> {
  const picks = new Map<string, SourcePick>();
  const opened = new Set<number>();
  for (const c of candidates) {
    const read = !opened.has(c.step) && opened.size < MAX_PAGES_TO_READ;
    if (read) opened.add(c.step);
    picks.set(c.url, { use: true, read });
  }
  return picks;
}

/** The second search, with each new query in its part's place; parts without a gap send nothing. */
export function gapSteps(steps: readonly ResearchStep[], gaps: readonly ResearchGap[]): ResearchStep[] {
  return steps.map((s, i) => {
    const gap = gaps.find((g) => g.step === i);
    return gap ? { ...s, query: gap.query, source: gap.source } : { ...s, query: null };
  });
}

/** Adds what the second round found. Sources already there keep their place and the user's ticks. */
export function mergeGathered(first: ResearchGathered, second: ResearchGathered): ResearchGathered {
  const known = new Set(first.candidates.map((c) => c.url));
  return {
    candidates: [...first.candidates, ...second.candidates.filter((c) => !known.has(c.url))],
    passages: first.passages,
    problems: [...first.problems, ...second.problems],
  };
}

/** New sources are used; the first of each part is also opened while there is room under the page limit. */
export function mergePicks(picks: ReadonlyMap<string, SourcePick>, added: readonly ResearchCandidate[]): ReadonlyMap<string, SourcePick> {
  const out = new Map(picks);
  let room = MAX_PAGES_TO_READ - pagesToRead(picks);
  for (const [url, pick] of defaultPicks(added.filter((c) => !picks.has(c.url)))) {
    const read = pick.read && room > 0;
    if (read) room--;
    out.set(url, { use: true, read });
  }
  return out;
}

export const pagesToRead = (picks: ReadonlyMap<string, SourcePick>): number => [...picks.values()].filter((p) => p.use && p.read).length;

/** The sources the report request carries, in the order they were found. */
export function reportSources(candidates: readonly ResearchCandidate[], picks: ReadonlyMap<string, SourcePick>): ResearchReportBody["sources"] {
  return candidates.flatMap((c) => {
    const p = picks.get(c.url);
    return p?.use ? [{ ...c, read: p.read }] : [];
  });
}

/** The report's first "# Title" line, for the saved file name. */
export function reportTitle(markdown: string, fallback: string): string {
  const line = /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim();
  return (line ?? fallback).slice(0, 200);
}

export const SOURCE_KIND_LABEL: Readonly<Record<ReportSource["kind"], string>> = {
  file: "your file",
  pdf: "your PDF",
  web_page: "web page, opened",
  web_abstract: "abstract only",
};
