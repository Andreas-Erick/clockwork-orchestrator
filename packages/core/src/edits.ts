import { z } from "zod";
import { ProviderId } from "./schemas.ts";

/**
 * Suggested edits (ADR-0018): the model proposes small find-and-replace changes to the user's text, each with a
 * reason; the user accepts or rejects each one. The model never rewrites the document wholesale, so nothing changes
 * that the user didn't see and accept.
 */

export const MAX_EDIT_TEXT = 60_000;
/** One model call sees at most this much text; longer documents are split at paragraph breaks. */
export const EDIT_CHUNK_CHARS = 5_000;

export const SuggestEditsBody = z.strictObject({
  text: z.string().min(1, "Paste or open some text first").max(MAX_EDIT_TEXT, `Up to ${MAX_EDIT_TEXT.toLocaleString("en-US")} characters at a time`),
  instruction: z.string().trim().min(3, "Say what to improve").max(1_000),
  provider: ProviderId,
  model: z.string().min(1).max(200),
});
export type SuggestEditsBody = z.infer<typeof SuggestEditsBody>;

/** What the model returns for one chunk (structured output). */
export const ProposedEdits = z.strictObject({
  edits: z
    .array(
      z.strictObject({
        find: z.string().min(1).max(1_000),
        replace: z.string().max(2_000),
        reason: z.string().max(300),
      }),
    )
    .max(40),
});
export type ProposedEdits = z.infer<typeof ProposedEdits>;

export const SuggestedEdit = z.strictObject({
  id: z.string(),
  /** Offsets into the original text: [start, end) is replaced by `replace`. */
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  original: z.string(),
  replace: z.string(),
  reason: z.string(),
});
export type SuggestedEdit = z.infer<typeof SuggestedEdit>;

export const SuggestEditsEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("progress"), done: z.number().int(), total: z.number().int() }),
  z.strictObject({ type: z.literal("edits"), edits: z.array(SuggestedEdit) }),
  /** dropped: proposals whose text wasn't found in the document, or that overlapped another edit. */
  z.strictObject({ type: z.literal("done"), count: z.number().int(), dropped: z.number().int() }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type SuggestEditsEvent = z.infer<typeof SuggestEditsEvent>;

/** Splits text into chunks of at most `max` characters, at paragraph breaks where possible, then at line breaks. */
export function chunkForEdits(text: string, max = EDIT_CHUNK_CHARS): { start: number; text: string }[] {
  const chunks: { start: number; text: string }[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + max, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const para = window.lastIndexOf("\n\n");
      const line = window.lastIndexOf("\n");
      const space = window.lastIndexOf(" ");
      const cut = para > max / 3 ? para + 2 : line > max / 3 ? line + 1 : space > max / 3 ? space + 1 : window.length;
      end = start + cut;
    }
    chunks.push({ start, text: text.slice(start, end) });
    start = end;
  }
  return chunks;
}

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Finds `find` in `text` from `from`: exactly, or with any run of whitespace matching any other. */
function locate(text: string, find: string, from: number): { start: number; end: number } | null {
  const exact = text.indexOf(find, from);
  if (exact >= 0) return { start: exact, end: exact + find.length };
  const words = find.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const re = new RegExp(words.map(escapeRegex).join("\\s+"), "g");
  re.lastIndex = from;
  const m = re.exec(text);
  return m ? { start: m.index, end: m.index + m[0].length } : null;
}

/**
 * Places the model's proposals in `chunk` (which starts at `offset` in the whole text). A proposal is kept when its
 * text is found, it changes something, and it doesn't overlap one already kept. Proposals are searched in order,
 * each after the previous match, falling back to the chunk's start.
 */
export function locateEdits(chunk: string, offset: number, proposals: ProposedEdits["edits"], idPrefix: string): { edits: SuggestedEdit[]; dropped: number } {
  const kept: SuggestedEdit[] = [];
  let dropped = 0;
  let cursor = 0;
  for (const [i, p] of proposals.entries()) {
    const at = locate(chunk, p.find, cursor) ?? locate(chunk, p.find, 0);
    const original = at ? chunk.slice(at.start, at.end) : "";
    const overlaps = at !== null && kept.some((k) => at.start + offset < k.end && k.start < at.end + offset);
    if (!at || overlaps || original === p.replace) {
      dropped++;
      continue;
    }
    kept.push({ id: `${idPrefix}-${i}`, start: at.start + offset, end: at.end + offset, original, replace: p.replace, reason: p.reason });
    cursor = at.end;
  }
  return { edits: kept.sort((a, b) => a.start - b.start), dropped };
}

/** The text with the accepted edits applied. Edits must not overlap (locateEdits guarantees it). */
export function applyEdits(text: string, accepted: readonly SuggestedEdit[]): string {
  let out = "";
  let at = 0;
  for (const e of [...accepted].sort((a, b) => a.start - b.start)) {
    if (e.start < at) continue;
    out += text.slice(at, e.start) + e.replace;
    at = e.end;
  }
  return out + text.slice(at);
}
