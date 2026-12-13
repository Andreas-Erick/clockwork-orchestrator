import type { MailLookup } from "@co/core";

/** Badge text for the mailbox lookups behind a chat reply. */
export function mailPillLabel(lookups: readonly MailLookup[]): string {
  const read = lookups.filter((l) => l.ok && l.tool === "gmail_read").length;
  const searched = lookups.filter((l) => l.ok && l.tool === "gmail_search").length;
  if (read === 0 && searched === 0) return "Couldn't open your Gmail";
  if (read === 0) return `Searched your Gmail${searched > 1 ? ` (${searched}×)` : ""}`;
  return `Read ${read} email${read === 1 ? "" : "s"} from Gmail`;
}

/** One line in the receipt: what was searched or opened, and whether it worked. */
export function mailLookupLine(l: MailLookup): string {
  const what = l.tool === "gmail_search" ? `Searched "${l.detail}"` : `Opened email ${l.detail}`;
  return `${what}${l.ok ? "" : " (failed)"} · ${l.durationMs} ms`;
}
