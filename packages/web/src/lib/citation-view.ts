import type { IntelligenceReceipt } from "@co/core";

type CitationCheck = NonNullable<IntelligenceReceipt["citationCheck"]>;

/** The receipt chip: green when every citation matched the sources, amber when something is left to check. */
export function citationPill(c: CitationCheck): { label: string; ok: boolean } {
  if (c.problems.length > 0) return { label: `${c.problems.length} citation issue${c.problems.length === 1 ? "" : "s"} to check`, ok: false };
  if (c.citations === 0) return { label: c.sources === 0 ? "No sources to cite" : "No citations", ok: c.sources === 0 };
  return { label: c.repaired ? "Fixed its citations ✓" : `${c.citations} citation${c.citations === 1 ? "" : "s"} checked ✓`, ok: true };
}

/** One plain sentence for the receipt body. */
export function citationSummary(c: CitationCheck): string {
  const sources = `${c.sources} source${c.sources === 1 ? "" : "s"} given`;
  if (c.sources === 0) return "No sources were given (turn on your files or attach a PDF), so the reply shouldn't cite anything.";
  const lead = c.repaired ? "After one repair pass, " : "";
  const rest =
    c.problems.length === 0
      ? "every citation points to a source and page the model was shown."
      : `${c.repaired ? "still " : ""}${c.problems.length} issue${c.problems.length === 1 ? "" : "s"} to check before using the text.`;
  const sentence = `${lead}${rest}`;
  return `${sources}. ${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}`;
}
