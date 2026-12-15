import type { IntelligenceReceipt } from "@co/core";

type WritingCheck = NonNullable<IntelligenceReceipt["writingCheck"]>;

/** The receipt chip: green when the reply matches what was asked, amber when something is left to check. */
export function writingPill(c: WritingCheck): { label: string; ok: boolean } {
  if (c.problems.length > 0) return { label: `${c.problems.length} writing issue${c.problems.length === 1 ? "" : "s"} to check`, ok: false };
  if (c.repaired) return { label: c.sourceChecked ? "Fixed figures to match the document ✓" : "Fixed to match your request ✓", ok: true };
  if (c.sourceChecked) return { label: "Figures match the document ✓", ok: true };
  return { label: `Matches ${c.constraints.join(", ")} ✓`, ok: true };
}

/** One plain sentence for the receipt body. */
export function writingSummary(c: WritingCheck): string {
  const checked = [
    ...(c.constraints.length ? [`the limits you asked for (${c.constraints.join(", ")})`] : []),
    ...(c.sourceChecked ? ["its figures and page numbers against the attached document"] : []),
  ].join(" and ");
  const lead = `Checked ${checked}.`;
  if (c.problems.length === 0) return c.repaired ? `${lead} The first draft missed; one repair pass fixed it.` : `${lead} Everything matched.`;
  return `${lead} ${c.repaired ? "After one repair pass, still" : "Still"} ${c.problems.length} issue${c.problems.length === 1 ? "" : "s"} to check before using the text.`;
}
