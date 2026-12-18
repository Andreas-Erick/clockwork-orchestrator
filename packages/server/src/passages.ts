import { extractSearchTerms } from "./search-terms.ts";

/**
 * Passages of one document, for picking the parts a question or a claim is about. Pages come from the "[page N]"
 * markers extraction writes, so every passage knows the page it can be cited by.
 */
export interface Passage {
  readonly index: number;
  readonly page: number | null;
  readonly text: string;
}

const PAGE_LINE = /^\[page (\d+)(?: ·[^\]\n]*)?\][ \t]*$/;

/** The document's pages, in order. Text before the first marker (or a document without markers) has page null. */
export function splitPages(text: string): { page: number | null; marker: string; text: string }[] {
  const pages: { page: number | null; marker: string; lines: string[] }[] = [{ page: null, marker: "", lines: [] }];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const m = PAGE_LINE.exec(line);
    if (m) pages.push({ page: Number(m[1]), marker: line.trim(), lines: [] });
    else pages.at(-1)!.lines.push(line);
  }
  return pages.map((p) => ({ page: p.page, marker: p.marker, text: p.lines.join("\n").trim() })).filter((p) => p.text);
}

/** The longest cut of `text` up to `max` characters that ends at a paragraph, line, sentence or word. */
export function cutPoint(text: string, max: number): number {
  if (text.length <= max) return text.length;
  const floor = Math.floor(max * 0.6);
  for (const sep of ["\n\n", "\n", ". ", " "]) {
    const at = text.lastIndexOf(sep, max - sep.length);
    if (at >= floor) return at + sep.length;
  }
  return max;
}

export function splitPassages(text: string, maxChars = 1_500): Passage[] {
  const out: Passage[] = [];
  for (const p of splitPages(text)) {
    let rest = p.text;
    while (rest.length > 0) {
      const cut = cutPoint(rest, maxChars);
      const piece = rest.slice(0, cut).trim();
      if (piece) out.push({ index: out.length, page: p.page, text: piece });
      rest = rest.slice(cut);
    }
  }
  return out;
}

/** Long words match by their first 70%, so "limitations" finds "limitation" and "conclude" finds "conclusion". */
function termPrefix(term: string): string {
  const t = term.toLowerCase();
  return /\d/.test(t) || t.length <= 5 ? t : t.slice(0, Math.max(5, Math.ceil(t.length * 0.7)));
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/** BM25 over one document's passages. Returns the index and score of every text that matches at all, best first. */
export function rankByKeywords(texts: readonly string[], query: string): { index: number; score: number }[] {
  const terms = [...new Set(extractSearchTerms(query, 40).flatMap(words).map(termPrefix))];
  if (terms.length === 0) return [];
  const docs = texts.map(words);
  const avg = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length) || 1;
  const matches = (word: string, term: string) => (/\d/.test(term) || term.length <= 3 ? word === term : word.startsWith(term));
  const counts = docs.map((d) => terms.map((t) => d.filter((w) => matches(w, t)).length));
  const idf = terms.map((_, i) => {
    const df = counts.filter((c) => c[i]! > 0).length;
    return Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
  });
  return counts
    .map((c, index) => ({ index, score: c.reduce((s, tf, i) => s + (idf[i]! * tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * docs[index]!.length) / avg)), 0) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
}

/** The best `k` passages for a query, put back in document order. */
export function bestPassages<T extends { readonly text: string }>(passages: readonly T[], query: string, k: number): T[] {
  return rankByKeywords(passages.map((p) => p.text), query)
    .slice(0, k)
    .sort((a, b) => a.index - b.index)
    .map((r) => passages[r.index]!);
}
