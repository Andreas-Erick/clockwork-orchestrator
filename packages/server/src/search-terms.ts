const STOP_WORDS = new Set(
  "the and for with that this from what where when which how why does are was were have has had into about can you please explain show tell".split(" "),
);

/**
 * The words of a question worth searching for, in any script (identifiers such as snake_case, SKUs and error codes
 * stay whole). Punctuation inside a term is kept: FTS5 then matches "self-contained" as a phrase.
 */
export function extractSearchTerms(query: string, max = 14): string[] {
  const raw = query.match(/[\p{L}\p{M}\p{N}_./:-]{2,64}/gu) ?? [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of raw) {
    const clean = token.replace(/^[./:-]+|[./:-]+$/g, "");
    if (clean.length < 2) continue;
    const lower = clean.toLowerCase();
    if (STOP_WORDS.has(lower) && raw.length > 2) continue;
    if (!seen.has(lower)) {
      seen.add(lower);
      unique.push(clean);
    }
  }
  return unique.slice(0, max);
}
