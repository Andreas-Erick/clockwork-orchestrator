import type { IntelligenceReceipt } from "@co/core";

type ClaimCheck = NonNullable<IntelligenceReceipt["claimCheck"]>;
type DocumentUse = NonNullable<IntelligenceReceipt["document"]>;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Supported" is as far as it goes: a small model read the passage, and it can be wrong either way. */
export function claimPill(c: ClaimCheck): { label: string; ok: boolean } {
  return { label: `${c.supported} of ${plural(c.checked, "statement")} supported`, ok: c.supported === c.checked };
}

export function claimSummary(c: ClaimCheck): string {
  const open = c.checked - c.supported;
  const unchecked = c.total - c.checked;
  return [
    `The model compared ${plural(c.checked, "statement")} with the passage each one rests on.`,
    c.repaired ? "It rewrote some that weren't supported." : "",
    open > 0 ? `${open === 1 ? "One still looks" : `${open} still look`} unsupported: check ${open === 1 ? "it" : "them"} yourself.` : "",
    unchecked > 0 ? `${plural(unchecked, "statement")} ${unchecked === 1 ? "wasn't" : "weren't"} checked.` : "",
    "It can be wrong, so check anything important.",
  ]
    .filter(Boolean)
    .join(" ");
}

export function documentPill(d: DocumentUse): { label: string; ok: boolean } {
  if (d.mode === "whole") return { label: "Read the whole document", ok: true };
  const read = d.partsRead ?? 0;
  const total = d.partsTotal ?? read;
  return { label: read === 0 ? "Document not needed here" : read === total ? `Read the document in ${total} parts` : `Read ${read} of ${total} parts`, ok: !d.partsCut };
}

export function documentSummary(d: DocumentUse): string {
  if (d.mode === "whole") return `${d.name}, read from start to end.`;
  const read = d.partsRead ?? 0;
  const total = d.partsTotal ?? read;
  if (read === 0) return `${d.name} wasn't needed for this message.`;
  const which = read === total ? `too long to read at once, so it was read in ${total} parts` : `only the ${plural(read, "part")} of ${total} that matched your question ${read === 1 ? "was" : "were"} read`;
  return `${d.name}: ${which}.${d.partsCut ? ` The notes on ${plural(d.partsCut, "part")} hit their length limit, so something may be missing.` : ""}`;
}
