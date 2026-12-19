import { z } from "zod";

/**
 * Inbox sorting learned from the user's own label decisions (ADR-0028). How someone files mail is habit, not
 * something a larger model knows, so earlier decisions are kept on this PC and shown as a second opinion.
 * They never change, hide or skip an email by themselves.
 */
export const LabelChange = z.strictObject({ add: z.array(z.string()), remove: z.array(z.string()) });
export type LabelChange = z.infer<typeof LabelChange>;

/** One spelling per change, so the same decision always counts as the same: labels sorted, duplicates dropped. */
export function labelChangeKey(c: LabelChange): string {
  const norm = (xs: readonly string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return [...norm(c.add).map((l) => `+${l}`), ...norm(c.remove).map((l) => `-${l}`)].join(" · ");
}

/** In words: "add Work, archive". An empty change means the user left the email as it was. */
export function describeLabelChange(key: string): string {
  if (!key) return "leave as it is";
  return key
    .split(" · ")
    .map((p) => {
      const label = p.slice(1);
      if (p.startsWith("+")) return `add ${label}`;
      return label.toUpperCase() === "INBOX" ? "archive" : label.toUpperCase() === "UNREAD" ? "mark as read" : `remove ${label}`;
    })
    .join(", ");
}

/** What the user usually does with an email like this one. */
export const UsualLabels = z.strictObject({
  id: z.string(),
  change: z.string(),
  /** "sender": every earlier decision about this sender was the same. "words": a small model trained on all decisions. */
  basis: z.enum(["sender", "words"]),
  /** Earlier decisions about this sender; 0 for "words". */
  times: z.number().int().nonnegative(),
  /** The proposal differs from it. */
  differs: z.boolean(),
});
export type UsualLabels = z.infer<typeof UsualLabels>;

export const TriageEntry = z.strictObject({
  id: z.string().uuid(),
  account: z.string(),
  sender: z.string(),
  proposed: z.string(),
  chosen: z.string(),
  createdAt: z.string(),
});
export type TriageEntry = z.infer<typeof TriageEntry>;

/** Trained on the older 80% of the decisions, tested on the newest 20%. */
export const TriageAccuracy = z.strictObject({
  tested: z.number().int().positive(),
  proposals: z.number().min(0).max(1),
  senders: z.number().min(0).max(1),
  words: z.number().min(0).max(1),
  /** Tested emails the user kept in the inbox that the word model would have archived. */
  wordsWronglyArchived: z.number().int().nonnegative(),
  /** The word model is shown only when it is clearly better than going by the sender. */
  wordsUsed: z.boolean(),
});
export type TriageAccuracy = z.infer<typeof TriageAccuracy>;

export const MIN_LABELS_FOR_WORDS = 200;

export const TriageReply = z.strictObject({ entries: z.array(TriageEntry), total: z.number().int().nonnegative(), accuracy: TriageAccuracy.nullable() });
export type TriageReply = z.infer<typeof TriageReply>;
