import type { SuggestedEdit } from "@co/core";

export type EditStatus = "pending" | "accepted" | "rejected";

export type Segment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "edit"; readonly edit: SuggestedEdit; readonly status: EditStatus };

/** The original text cut into plain runs and suggested edits, in order, for inline review. */
export function segmentsOf(text: string, edits: readonly SuggestedEdit[], status: ReadonlyMap<string, EditStatus>): Segment[] {
  const out: Segment[] = [];
  let at = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    if (edit.start < at) continue;
    if (edit.start > at) out.push({ kind: "text", text: text.slice(at, edit.start) });
    out.push({ kind: "edit", edit, status: status.get(edit.id) ?? "pending" });
    at = edit.end;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}

export const acceptedOf = (edits: readonly SuggestedEdit[], status: ReadonlyMap<string, EditStatus>): SuggestedEdit[] =>
  edits.filter((e) => status.get(e.id) === "accepted");

export function tally(edits: readonly SuggestedEdit[], status: ReadonlyMap<string, EditStatus>): Record<EditStatus, number> {
  const t = { pending: 0, accepted: 0, rejected: 0 };
  for (const e of edits) t[status.get(e.id) ?? "pending"]++;
  return t;
}

/** Editing instructions offered as one-click starts; the user can type their own. */
export const EDIT_PRESETS: readonly { readonly label: string; readonly instruction: string }[] = [
  { label: "Grammar and spelling", instruction: "Fix grammar, spelling and punctuation only. Don't change the wording otherwise." },
  { label: "Clearer and shorter", instruction: "Make it clearer and more concise: cut filler, split long sentences, prefer plain words." },
  { label: "Formal academic", instruction: "Make the tone formal and academic, suitable for an IEEE paper. Keep every citation as it is." },
  { label: "Friendlier email", instruction: "Make this email warmer and more direct, without making it longer." },
];
