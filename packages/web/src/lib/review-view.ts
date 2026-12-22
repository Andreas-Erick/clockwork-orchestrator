import { labelChangeKey, type DecideToolCallBody, type ReviewRun, type RunEmail, type ToolCallRecord, type ToolPreview } from "@co/core";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type LabelsPreview = Extract<ToolPreview, { kind: "email_labels" }>;
export type LabelItem = ToolCallRecord & { readonly preview: LabelsPreview };

/** The same change in the same mailbox, so it can be accepted in one go. */
export interface LabelGroup {
  readonly key: string;
  readonly account: string;
  /** "add Receipts, archive"; labels that don't exist yet are marked. */
  readonly change: string;
  readonly items: readonly LabelItem[];
}

const isLabels = (c: ToolCallRecord): c is LabelItem => c.preview.kind === "email_labels";

export const draftsOf = (items: readonly ToolCallRecord[]): ToolCallRecord[] => items.filter((c) => c.preview.kind === "email_draft");

function changeInWords(p: LabelsPreview): string {
  const added = p.add.map((l) => `add ${l}${p.created.includes(l) ? " (new label)" : ""}`);
  const removed = p.remove.map((l) => (l.toUpperCase() === "INBOX" ? "archive" : l.toUpperCase() === "UNREAD" ? "mark as read" : `remove ${l}`));
  const text = [...added, ...removed].join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function labelGroups(items: readonly ToolCallRecord[]): LabelGroup[] {
  const groups = Map.groupBy(items.filter(isLabels), (c) => `${c.preview.account}\n${labelChangeKey(c.preview)}`);
  return [...groups].map(([key, list]) => ({ key, account: list[0]!.preview.account, change: changeInWords(list[0]!.preview), items: list }));
}

/**
 * The decision for one proposal, given the emails the user left ticked. Agreeing with all of them is a plain approval,
 * which teaches nothing; taking an email out is the user's own choice, and is remembered as one (ADR-0028).
 */
export function labelDecision(item: LabelItem, unticked: ReadonlySet<string>): DecideToolCallBody {
  const ids = item.preview.messages.map((m) => m.id);
  const kept = ids.filter((id) => !unticked.has(`${item.id}:${id}`));
  if (kept.length === ids.length) return { decision: "approve" };
  return kept.length === 0 ? { decision: "deny" } : { decision: "edit", args: { ...item.args, ids: kept } };
}

/** Emails the run saw and proposed nothing for. A missed email is the mistake to look for. */
export function leftAlone(run: ReviewRun): RunEmail[] {
  const handled = new Set(run.handled);
  return run.emails.filter((m) => !handled.has(m.id));
}

function dayInWords(iso: string, now: Date): string {
  const at = new Date(iso);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return at.getHours() < 12 ? "This morning" : "Today";
  return days === 1 ? "Yesterday" : at.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
}

/** "This morning: 14 emails looked at. 9 label changes and 3 drafts are ready for you." Counted by code. */
export function reviewLine(run: ReviewRun, now: Date): string {
  const drafts = draftsOf(run.items).length;
  const labelled = run.items.filter(isLabels).reduce((n, c) => n + c.preview.messages.length, 0);
  const ready = [labelled ? `label changes for ${plural(labelled, "email")}` : "", drafts ? plural(drafts, "draft") : ""].filter(Boolean).join(" and ");
  const seen = run.emails.length ? `${plural(run.emails.length, "email")} looked at, ` : "";
  return `${dayInWords(run.task.updatedAt, now)}: ${seen}${ready} ready for you.`;
}
