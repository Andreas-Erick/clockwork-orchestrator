import type { IntelligenceReceipt, RagCitation } from "@co/core";

type CitationCheck = NonNullable<IntelligenceReceipt["citationCheck"]>;

/** The receipt chip: green only when citations were made and all matched; amber when nothing could be cited. */
export function citationPill(c: CitationCheck): { label: string; ok: boolean } {
  if (c.problems.length > 0) return { label: `${c.problems.length} citation issue${c.problems.length === 1 ? "" : "s"} to check`, ok: false };
  if (c.citations === 0) return { label: c.sources === 0 ? "No sources given: nothing cited" : "No citations", ok: false };
  return { label: c.repaired ? "Fixed its citations ✓" : `${c.citations} citation${c.citations === 1 ? "" : "s"} checked ✓`, ok: true };
}

/** One plain sentence for the receipt body. */
export function citationSummary(c: CitationCheck): string {
  if (c.sources === 0) return "No sources were given, so nothing could be cited. Attach a PDF or tick Use my folder, then ask again.";
  const sources = `${c.sources} source${c.sources === 1 ? "" : "s"} given`;
  const lead = c.repaired ? "After one repair pass, " : "";
  const rest =
    c.problems.length === 0
      ? c.citations === 0
        ? "the reply didn't cite any of them."
        : "every citation points to a source and page the model was shown."
      : `${c.repaired ? "still " : ""}${c.problems.length} issue${c.problems.length === 1 ? "" : "s"} to check before using the text.`;
  const sentence = `${lead}${rest}`;
  return `${sources}. ${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}

/** Where a retrieved passage came from, in words: "paper.pdf, page 6" or "notes.md, lines 12–20". */
export function citationLabel(c: Pick<RagCitation, "source" | "startLine" | "endLine">): string {
  const page = /^(.*)#page=(\d+)$/.exec(c.source);
  if (page) return `${page[1]}, page ${page[2]}`;
  if (c.startLine === undefined) return c.source;
  if (c.endLine === undefined || c.endLine === c.startLine) return `${c.source}, line ${c.startLine}`;
  return `${c.source}, lines ${c.startLine}–${c.endLine}`;
}
