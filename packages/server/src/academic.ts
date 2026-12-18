import { neutralizeTags, UNTRUSTED_CONTEXT_NOTE } from "./rag.ts";

/**
 * Academic mode (IEEE, ADR-0012). The model may cite only the sources it was actually shown: retrieved passages
 * from the user's folder and an attached document, numbered [1]..[k] by document, each with the pages it saw.
 * After the reply, a deterministic check finds citations to sources or pages it wasn't given and a reference
 * list that doesn't match; one repair pass is asked for, and anything left is reported, never hidden.
 */

export interface RetrievedPassage {
  /** "papers/a.pdf#page=6" for a PDF page chunk, or a plain relative path. */
  readonly source: string;
  readonly header: string;
  readonly content: string;
}

export interface AcademicSource {
  readonly n: number;
  /** The document: a workspace path without its #page part, or the attachment's name. */
  readonly key: string;
  readonly title: string | null;
  /** Pages of this source the model was shown (empty when the source has no pages, or they aren't known). */
  readonly pages: readonly number[];
  readonly kind: "pdf" | "file" | "attachment" | "web";
}

/** A web source for a research report (ADR-0017): a page read in full, or a search result's abstract. */
export interface WebSourceText {
  readonly title: string;
  readonly url: string;
  readonly text: string;
  /** For an online PDF: the passages shown, each with its page, so citations can name pages. */
  readonly passages?: readonly { readonly page: number | null; readonly text: string }[];
}

const PAGE_FRAGMENT = /#page=(\d+)$/;
const PAGE_MARKER = /^\[page (\d+)(?: ·[^\]\n]*)?\]$/gm;
const HEADER_CONTEXT = /\| Context: (.*)$/;

/** Pages named by "[page N]" markers in an extracted document. */
export function pagesInText(text: string): number[] {
  return [...new Set([...text.matchAll(PAGE_MARKER)].map((m) => Number(m[1])))].sort((a, b) => a - b);
}

export interface NumberedSources {
  readonly sources: AcademicSource[];
  readonly passagesBlock: string;
  /** Every passage shown, by source number and page, for checking claims against what they cite. */
  readonly corpus: { source: number; page: number | null; text: string }[];
}

/**
 * Numbers the documents behind the retrieved passages (in order of first appearance) and, after them, an attached
 * document. Each passage is relabelled with the citation the model should use for it.
 */
export function numberSources(
  passages: readonly RetrievedPassage[],
  attachment?: { name: string; pages: readonly number[] },
  web: readonly WebSourceText[] = [],
): NumberedSources {
  const byKey = new Map<string, { n: number; title: string | null; pages: Set<number>; kind: AcademicSource["kind"] }>();
  const labelled: string[] = [];
  const corpus: NumberedSources["corpus"] = [];
  for (const p of passages) {
    const page = PAGE_FRAGMENT.exec(p.source);
    const key = p.source.replace(PAGE_FRAGMENT, "");
    let entry = byKey.get(key);
    if (!entry) {
      const context = HEADER_CONTEXT.exec(p.header)?.[1]?.trim() ?? null;
      entry = { n: byKey.size + 1, title: context && context !== key.split("/").at(-1) ? context : null, pages: new Set(), kind: page ? "pdf" : "file" };
      byKey.set(key, entry);
    }
    if (page) entry.pages.add(Number(page[1]));
    corpus.push({ source: entry.n, page: page ? Number(page[1]) : null, text: p.content });
    const cite = page ? `[${entry.n}, p. ${page[1]}]` : `[${entry.n}]`;
    labelled.push(`<source_passage source="${entry.n}" cite="${cite}">\n${neutralizeTags(p.content)}\n</source_passage>`);
  }
  const sources: AcademicSource[] = [...byKey.entries()].map(([key, e]) => ({ n: e.n, key, title: e.title, pages: [...e.pages].sort((a, b) => a - b), kind: e.kind }));
  if (attachment) {
    sources.push({ n: sources.length + 1, key: attachment.name, title: null, pages: [...attachment.pages], kind: "attachment" });
  }
  for (const w of web) {
    const n = sources.length + 1;
    const shown = w.passages ?? [{ page: null, text: w.text }];
    sources.push({ n, key: w.url, title: w.title || null, pages: [...new Set(shown.flatMap((p) => p.page ?? []))].sort((a, b) => a - b), kind: "web" });
    for (const p of shown) {
      corpus.push({ source: n, page: p.page, text: p.text });
      labelled.push(`<source_passage source="${n}" cite="[${n}${p.page !== null ? `, p. ${p.page}` : ""}]">\n${neutralizeTags(p.text)}\n</source_passage>`);
    }
  }
  return { sources, passagesBlock: labelled.length ? `${UNTRUSTED_CONTEXT_NOTE}${labelled.join("\n\n")}` : "", corpus };
}

const describe = (s: AcademicSource) => {
  const name = s.title ? `"${s.title}" (${s.key})` : s.key;
  const pages = s.pages.length ? `; pages you were shown: ${s.pages.join(", ")}` : "";
  const where = s.kind === "attachment" ? "; the attached document (cite pages from its [page N] markers)" : "";
  return `[${s.n}] ${name}${pages}${where}`;
};

/** The system instructions for academic mode, with the numbered source list. */
export function academicDirective(sources: readonly AcademicSource[]): string {
  if (sources.length === 0) {
    return [
      "Academic mode (IEEE). No sources were provided for this request.",
      "Write without citations, mark claims that need a source with [citation needed], and do not include a reference list.",
      "Never invent a source, author, title, year, page or DOI.",
    ].join(" ");
  }
  return [
    "Academic mode (IEEE). Write in a formal academic register.",
    "Cite ONLY the numbered sources listed here, in IEEE style: [1], [1, p. 6], [2, pp. 6–7]. Use the page given on each passage's cite label; never cite a page you weren't shown.",
    "Every factual claim drawn from a source needs a citation. If the sources don't support a claim, leave it out or say the sources don't cover it.",
    "End with a heading 'References' listing, in number order, only the sources you cited, in IEEE format, using only details present in the sources (title, authors and year if the text states them). Never invent a source, author, title, year, page or DOI.",
    `Sources:\n${sources.map(describe).join("\n")}`,
  ].join("\n");
}

export interface CitationProblem {
  readonly kind: "unknown_source" | "page_not_given" | "no_reference_list" | "missing_reference" | "extra_reference" | "uncited_reference" | "no_citations";
  readonly severity: "error" | "warning";
  readonly detail: string;
}

export interface CitationCheck {
  readonly cited: readonly number[];
  readonly citationCount: number;
  readonly problems: readonly CitationProblem[];
}

const REFERENCES_HEADING = /^[ \t]{0,3}(?:#{1,6}[ \t]*)?(?:\*\*|__)?(?:References|Bibliography|Works Cited)(?:\*\*|__)?:?[ \t]*$/im;
/** Bracketed groups that start with a digit and aren't Markdown link text. */
const BRACKET = /\[(\d[^[\]\n]{0,60})\](?!\()/g;
const PAGE_PART = /(?:,\s*|\s+)(pp?)\.\s*(\d+)(?:\s*[–—-]\s*(\d+))?\s*$/;
/** Numbers above this inside brackets are years or quantities, not source numbers. */
const MAX_SOURCE_NUMBER = 200;

interface InText {
  readonly sources: number[];
  readonly pages: number[];
}

/** Parses one bracket's inside: "2", "1, 3", "1–3", "2, p. 6", "2, pp. 6–7". Null when it isn't a citation. */
export function parseCitation(inside: string): InText | null {
  let rest = inside.trim();
  const pages: number[] = [];
  const pagePart = PAGE_PART.exec(rest);
  if (pagePart) {
    const from = Number(pagePart[2]);
    const to = pagePart[3] ? Number(pagePart[3]) : from;
    if (to >= from && to - from <= 50) for (let p = from; p <= to; p++) pages.push(p);
    rest = rest.slice(0, pagePart.index).trim();
  }
  const sources: number[] = [];
  for (const part of rest.split(",").map((x) => x.trim())) {
    const range = /^(\d+)\s*[–—-]\s*(\d+)$/.exec(part);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b < a || b - a > 50) return null;
      for (let n = a; n <= b; n++) sources.push(n);
    } else if (/^\d+$/.test(part)) sources.push(Number(part));
    else return null; // "[2 apples]", "[1a]": not a citation
  }
  if (sources.length === 0 || sources.some((n) => n < 1 || n > MAX_SOURCE_NUMBER)) return null;
  return { sources, pages };
}

/** Checks an academic reply's citations and reference list against the sources it was given. */
export function checkIeeeCitations(answer: string, sources: readonly AcademicSource[]): CitationCheck {
  const heading = REFERENCES_HEADING.exec(answer);
  const body = heading ? answer.slice(0, heading.index) : answer;
  const refs = heading ? answer.slice(heading.index + heading[0].length) : "";
  const byN = new Map(sources.map((s) => [s.n, s]));
  const problems: CitationProblem[] = [];
  const add = (p: CitationProblem) => {
    if (!problems.some((q) => q.kind === p.kind && q.detail === p.detail)) problems.push(p);
  };

  const cited = new Set<number>();
  let citationCount = 0;
  for (const m of body.matchAll(BRACKET)) {
    const c = parseCitation(m[1]!);
    if (!c) continue;
    citationCount++;
    for (const n of c.sources) {
      cited.add(n);
      const s = byN.get(n);
      if (!s) {
        add({ kind: "unknown_source", severity: "error", detail: `[${n}] isn't one of the ${sources.length} source${sources.length === 1 ? "" : "s"} provided.` });
        continue;
      }
      if (c.sources.length === 1 && s.pages.length) {
        const missing = c.pages.filter((p) => !s.pages.includes(p));
        if (missing.length) add({ kind: "page_not_given", severity: "error", detail: `[${n}] cites page ${missing.join(", ")}, which wasn't among the pages provided (${s.pages.join(", ")}).` });
      }
    }
  }

  const listed = new Set<number>();
  for (const m of refs.matchAll(/^\s*(?:[-*]\s*)?\[(\d+)\]/gm)) listed.add(Number(m[1]));
  if (cited.size > 0 && !heading) add({ kind: "no_reference_list", severity: "error", detail: "The reply cites sources but has no References section." });
  if (heading) {
    for (const n of [...cited].sort((a, b) => a - b)) {
      if (byN.has(n) && !listed.has(n)) add({ kind: "missing_reference", severity: "error", detail: `[${n}] is cited but missing from the References.` });
    }
    for (const n of [...listed].sort((a, b) => a - b)) {
      if (!byN.has(n)) add({ kind: "extra_reference", severity: "error", detail: `References lists [${n}], but that isn't one of the sources provided.` });
      else if (!cited.has(n)) add({ kind: "uncited_reference", severity: "warning", detail: `[${n}] is in the References but never cited in the text.` });
    }
  }
  if (sources.length > 0 && citationCount === 0 && body.trim().length > 300) {
    add({ kind: "no_citations", severity: "warning", detail: "The reply cites none of the sources provided." });
  }
  return { cited: [...cited].sort((a, b) => a - b), citationCount, problems };
}

/** The reply without its References section, for checks that concern the text itself (such as a word limit). */
export function withoutReferences(answer: string): string {
  const heading = REFERENCES_HEADING.exec(answer);
  return heading ? answer.slice(0, heading.index) : answer;
}

export const citationErrors = (c: CitationCheck): CitationProblem[] => c.problems.filter((p) => p.severity === "error");

/** The repair request: what's wrong, and the sources that may be cited. */
export function citationRepairPrompt(check: CitationCheck, sources: readonly AcademicSource[]): string {
  return [
    "A citation check of your reply found these problems:",
    ...citationErrors(check).map((p) => `- ${p.detail}`),
    sources.length ? `Cite only these sources:\n${sources.map(describe).join("\n")}` : "No sources were provided: remove every citation and reference.",
    "Return ONLY the corrected full reply. Remove or rephrase any claim you can't support with these sources; don't add new sources.",
  ].join("\n\n");
}
