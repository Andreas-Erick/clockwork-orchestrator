import { MIN_LABELS_FOR_WORDS, type TriageReply, type UsualLabels } from "@co/core";

export const usualTitle = (u: Pick<UsualLabels, "basis" | "times">): string =>
  u.basis === "sender" ? `You made the same choice for this sender ${u.times} times before.` : "Suggested from the words in emails you labelled before. It can be wrong.";

const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** How good each way of sorting was on the user's newest decisions, or why that isn't known yet. */
export function triageLine(r: Pick<TriageReply, "total" | "accuracy">): string {
  const a = r.accuracy;
  if (!a) return `From ${MIN_LABELS_FOR_WORDS} decisions on, the app also learns from the words in emails, and tests whether that helps. You have ${r.total}.`;
  const measured = `On your newest ${a.tested} decisions: the model's proposals matched ${pct(a.proposals)}, going by the sender ${pct(a.senders)}, going by the words ${pct(a.words)}.`;
  const archived = a.wordsWronglyArchived ? ` Going by the words would have archived ${a.wordsWronglyArchived} you kept.` : "";
  return `${measured}${archived} ${a.wordsUsed ? "Words are used for senders you haven't decided about." : "Words aren't clearly better than the sender, so they aren't used."}`;
}
