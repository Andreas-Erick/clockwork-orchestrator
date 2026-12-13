import { MAX_PAGES_TO_READ, type ReportSource, type ResearchCandidate, type ResearchReportBody } from "@co/core";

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
  web_page: "web page, read in full",
  web_abstract: "abstract only",
};
