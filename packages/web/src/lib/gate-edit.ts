import { z } from "zod";

/**
 * Checks for the plain edit forms on approval cards, matching the tools' input schemas on the server, so an edit the
 * server would refuse stays on the card with a reason instead of failing the step and losing the edit (code-breaker CB-A3).
 */

/** Comma- or line-separated list, trimmed, empties dropped (label names). */
export const splitList = (text: string): string[] =>
  text
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

/** Recipients as people type them: commas, semicolons (Outlook) or new lines, and "Name <address>". */
export const recipientsOf = (text: string): string[] =>
  text
    .split(/[,;\n]/)
    .map((x) => (/<([^<>]+)>/.exec(x)?.[1] ?? x).trim())
    .filter(Boolean);

const Email = z.email();

export function draftEditProblem(to: readonly string[], cc: readonly string[]): string | null {
  if (to.length === 0) return "Keep at least one recipient, or choose Deny.";
  const bad = [...to, ...cc].find((a) => !Email.safeParse(a).success);
  return bad === undefined ? null : `"${bad}" isn't an email address. Separate addresses with commas.`;
}

export function labelEditProblem(keptEmails: number, add: readonly string[], remove: readonly string[]): string | null {
  if (keptEmails === 0) return "Keep at least one email, or choose Deny.";
  if (add.length + remove.length === 0) return "Add or remove at least one label, or choose Deny.";
  return null;
}

export function webEditProblem(action: "search" | "read", text: string): string | null {
  const value = text.trim();
  if (action === "search") return value.length >= 2 ? null : "Search for at least 2 characters, or choose Deny.";
  const url = URL.canParse(value) ? new URL(value) : null;
  return url && (url.protocol === "https:" || url.protocol === "http:") ? null : "Use a full web address starting with https://, or choose Deny.";
}
