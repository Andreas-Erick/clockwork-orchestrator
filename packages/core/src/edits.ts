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

/** Matches a word however its accents are stored: "é" can be one character, or an e followed by an accent. */
const eitherForm = (word: string) =>
  Array.from(word.normalize("NFC"), (c) => {
    const apart = c.normalize("NFD");
    return apart === c ? escapeRegex(c) : `(?:${c}|${apart})`;
  }).join("");

/** Finds `find` in `text` from `from`: exactly, or with any run of whitespace matching any other. */
function locate(text: string, find: string, from: number): { start: number; end: number } | null {
  const exact = text.indexOf(find, from);
  if (exact >= 0) return { start: exact, end: exact + find.length };
  const words = find.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const re = new RegExp(words.map(eitherForm).join("\\s+"), "g");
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
    if (!at || overlaps || original.normalize("NFC") === p.replace.normalize("NFC")) {
      dropped++;
      continue;
    }
    kept.push({ id: `${idPrefix}-${i}`, start: at.start + offset, end: at.end + offset, original, replace: p.replace, reason: p.reason });
    cursor = at.end;
  }
  return { edits: kept.flatMap(splitEdit).sort((a, b) => a.start - b.start), dropped };
}

/** Spans of at most this many tokens are split by a word diff; longer ones are kept whole. */
const MAX_SPLIT_TOKENS = 600;
/** Unchanged runs shorter than this many tokens are merged into the edits around them, so "a b" → "c d" stays one edit. */
const MIN_GAP_TOKENS = 3;

const tokens = (s: string) => s.match(/\s+|[^\s]+/g) ?? [];

/**
 * Splits one edit into the smallest changed runs of words (a word-level LCS diff), each keeping the edit's reason.
 * Models often return a whole sentence or paragraph as one edit; reviewing word by word is what the user wants.
 */
export function splitEdit(e: SuggestedEdit): SuggestedEdit[] {
  const a = tokens(e.original);
  const b = tokens(e.replace);
  if (a.length > MAX_SPLIT_TOKENS || b.length > MAX_SPLIT_TOKENS || a.length + b.length <= 2) return [e];
  // Compared in one form, so words whose accents are only stored differently count as unchanged.
  const [x, y] = [a, b].map((side) => side.map((t) => t.normalize("NFC"))) as [string[], string[]];
  // lcs[i][j]: length of the longest common subsequence of a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = x[i] === y[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  // Walk the table into hunks: [aStart, aEnd, bStart, bEnd] in tokens.
  const hunks: [number, number, number, number][] = [];
  let i = 0;
  let j = 0;
  let open: [number, number, number, number] | null = null;
  let lastEnd: [number, number] | null = null;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && x[i] === y[j]) {
      if (open) (hunks.push(open), (lastEnd = [open[1], open[3]]), (open = null));
      i++;
      j++;
      continue;
    }
    if (!open) {
      const prev = hunks.at(-1);
      // Reopen the previous hunk when only a few unchanged tokens separate them.
      if (prev && lastEnd && i - prev[1] < MIN_GAP_TOKENS && j - prev[3] < MIN_GAP_TOKENS) open = hunks.pop()!;
      else open = [i, i, j, j];
    }
    if (j < b.length && (i >= a.length || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) j++;
    else i++;
    open[1] = i;
    open[3] = j;
  }
  if (open) hunks.push(open);
  if (hunks.length === 0) return [e];
  const offsetOf = (toks: string[], n: number) => toks.slice(0, n).join("").length;
  return hunks.map(([as, ae0, bs, be0], k) => {
    let ae = ae0;
    let be = be0;
    // "are not " → "isn't " shows as "are not" → "isn't": trailing whitespace both sides share stays outside.
    while (ae > as && be > bs && a[ae - 1] === b[be - 1] && /^\s+$/.test(a[ae - 1]!)) (ae--, be--);
    const start = e.start + offsetOf(a, as);
    const original = a.slice(as, ae).join("");
    return { id: hunks.length === 1 ? e.id : `${e.id}.${k}`, start, end: start + original.length, original, replace: b.slice(bs, be).join(""), reason: e.reason };
  });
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
