import { z } from "zod";
import { AppError } from "@co/core";
import { decodeXmlEntities, extractTag, stripHtmlToText } from "./intel-parsers.ts";
import { htmlToText, removeTagBlocks, tagBlocks } from "./markup.ts";
import { extractPdfText, formatPdfText, looksLikePdf } from "./pdf.ts";
import { safeGet } from "./web.ts";

/**
 * Web research sources (ADR-0014). Scholarly search needs no account: OpenAlex (papers, with abstracts), arXiv
 * (preprints) and Wikipedia. General web search uses Brave Search with the user's own API key. Only the query goes
 * out; results and pages come back as untrusted text.
 */

export const SearchSource = z.enum(["scholar", "arxiv", "wikipedia", "web"]);
export type SearchSource = z.infer<typeof SearchSource>;

export const SOURCE_LABELS: Readonly<Record<SearchSource, string>> = {
  scholar: "Academic papers (OpenAlex)",
  arxiv: "Research preprints (arXiv)",
  wikipedia: "Wikipedia",
  web: "The whole web (Brave Search)",
};

export interface SearchResult {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
  readonly year: number | null;
  readonly authors: readonly string[];
  readonly venue: string | null;
  readonly doi: string | null;
}

export interface FetchedPage {
  readonly url: string;
  readonly title: string | null;
  readonly kind: "html" | "pdf" | "text";
  readonly text: string;
  readonly truncated: boolean;
}

export interface WebEndpoints {
  readonly openalex: string;
  readonly arxiv: string;
  readonly wikipedia: string;
  readonly brave: string;
}

export const DEFAULT_WEB_ENDPOINTS: WebEndpoints = {
  openalex: "https://api.openalex.org",
  arxiv: "https://export.arxiv.org",
  wikipedia: "https://en.wikipedia.org",
  brave: "https://api.search.brave.com",
};

/** What a research task may use: search and read pages. Present in a tool context only when the task allows the web. */
export interface WebClient {
  /** Sources usable right now (general web search needs a Brave key). */
  sources(): SearchSource[];
  search(source: SearchSource, query: string, max: number, signal: AbortSignal): Promise<SearchResult[]>;
  /** `maxChars`: how much of the page's text to return (12,000 for the tools; reports read more and pick passages). */
  read(url: string, signal: AbortSignal, maxChars?: number): Promise<FetchedPage>;
}

const PAGE_TEXT_CHARS = 12_000;

/** The paper itself for an arXiv address; its /abs/ page holds only the abstract the search already returned. */
export function arxivPdfUrl(url: string): string {
  return url.replace(/^https?:\/\/(?:www\.|export\.)?arxiv\.org\/abs\//i, "https://arxiv.org/pdf/");
}

const ARXIV_STOP = new Set("a an and are as at by do does for from how in is it of on or that the to what when which why with not andnot".split(" "));

/** arXiv joins bare words with OR, so each term gets its own field and an explicit operator. Quoted phrases stay whole. */
export function arxivQuery(query: string, operator: "AND" | "OR"): string {
  const terms = [...query.matchAll(/"([^"]{2,80})"|([\p{L}\p{N}][\p{L}\p{N}.-]*)/gu)]
    .map((m) => (m[1] !== undefined ? `"${m[1].trim()}"` : m[2]!.replace(/[.-]+$/, "")))
    .filter((t) => t && !ARXIV_STOP.has(t.toLowerCase()))
    .slice(0, 10);
  return terms.length ? terms.map((t) => `all:${t}`).join(` ${operator} `) : `all:${query}`;
}

/** OpenAlex stores abstracts as word → positions; this puts the words back in order. */
export function abstractFromIndex(index: Record<string, number[]> | null | undefined): string {
  if (!index) return "";
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) for (const p of positions) if (p >= 0 && p < 5_000) words[p] = word;
  return words.filter(Boolean).join(" ");
}

const OpenAlexWorks = z.object({
  results: z.array(
    z.object({
      id: z.string(),
      doi: z.string().nullable().optional(),
      display_name: z.string().nullable().optional(),
      publication_year: z.number().nullable().optional(),
      authorships: z.array(z.object({ author: z.object({ display_name: z.string().nullable().optional() }) })).optional(),
      primary_location: z.object({ source: z.object({ display_name: z.string().nullable().optional() }).nullable().optional() }).nullable().optional(),
      abstract_inverted_index: z.record(z.string(), z.array(z.number())).nullable().optional(),
      open_access: z.object({ oa_url: z.string().nullable().optional() }).nullable().optional(),
    }),
  ),
});
const WikiSearch = z.object({ query: z.object({ search: z.array(z.object({ title: z.string(), snippet: z.string() })) }) });
const BraveWeb = z.object({ web: z.object({ results: z.array(z.object({ title: z.string(), url: z.string(), description: z.string().optional(), age: z.string().optional() })) }).optional() });

/**
 * The readable part of a page: its <main> or <article> when it has one, without navigation, headers, footers,
 * sidebars and forms, so the model's few thousand characters go to the content rather than the menus.
 */
export function pageText(html: string): string {
  let part = tagBlocks(html, "main")[0] ?? tagBlocks(html, "article")[0] ?? html;
  for (const tag of ["nav", "header", "footer", "aside"]) part = removeTagBlocks(part, tag);
  const text = readable(removeTagBlocks(part, "form"));
  if (text.length >= FORM_PAGE_CHARS) return text;
  // Some sites put the whole page in one form; then next to nothing is left without it.
  const withForms = readable(part);
  return withForms.length >= text.length + FORM_PAGE_CHARS ? withForms : text;
}

const FORM_PAGE_CHARS = 200;

function readable(html: string): string {
  return htmlToText(html)
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Page bytes as text, in the encoding the server or the page names. UTF-8 when neither does. */
export function decodePage(body: Uint8Array, contentType: string): string {
  const named = /charset\s*=\s*["']?\s*([\w.:-]+)/i;
  const start = new TextDecoder("latin1").decode(body.subarray(0, 2_048));
  const meta = /<meta\b[^>]{0,500}>/gi;
  // A page whose <meta> can be read as plain bytes isn't UTF-16, whatever it says.
  const inPage = start.match(meta)?.map((tag) => named.exec(tag)?.[1]).find((c) => c !== undefined && !/^utf-?16/i.test(c));
  const label = named.exec(contentType)?.[1] ?? inPage;
  try {
    return new TextDecoder(label ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder().decode(body); // an encoding nobody knows
  }
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export function createWebClient(deps: { braveKey: () => string | null; openalexKey?: () => string | null; endpoints?: Partial<WebEndpoints>; allowLoopback?: boolean }): WebClient {
  const ep: WebEndpoints = { ...DEFAULT_WEB_ENDPOINTS, ...deps.endpoints };
  const allowLoopback = deps.allowLoopback ?? false;

  async function getJson<S extends z.ZodType>(url: string, schema: S, signal: AbortSignal, headers: Record<string, string> = {}): Promise<z.output<S>> {
    const res = await safeGet(url, { signal, allowLoopback, maxBytes: 4 * 1024 * 1024, headers: { accept: "application/json", ...headers } });
    if (res.status === 429) throw new AppError("engine_error", `${new URL(url).hostname} is limiting requests. Try again in a minute.`);
    if (res.status === 401 || res.status === 403) throw new AppError("forbidden", `${new URL(url).hostname} refused the request (HTTP ${res.status}). Check the API key.`);
    if (res.status < 200 || res.status >= 300) throw new AppError("engine_error", `${new URL(url).hostname} answered HTTP ${res.status}.`);
    let raw: unknown;
    try {
      raw = JSON.parse(res.body.toString("utf8"));
    } catch {
      throw new AppError("engine_error", `${new URL(url).hostname} sent a reply that isn't JSON.`);
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AppError("engine_error", `${new URL(url).hostname} sent a reply Clockwork couldn't read.`);
    return parsed.data;
  }

  async function scholar(query: string, max: number, signal: AbortSignal): Promise<SearchResult[]> {
    const key = deps.openalexKey?.() ?? null;
    const fields = "id,doi,display_name,publication_year,authorships,primary_location,abstract_inverted_index,open_access";
    const data = await getJson(`${ep.openalex}/works?search=${encodeURIComponent(query)}&per-page=${max}&select=${fields}`, OpenAlexWorks, signal, key ? { authorization: `Bearer ${key}` } : {});
    return data.results.map((w) => ({
      title: w.display_name ?? "(untitled)",
      url: arxivPdfUrl(w.open_access?.oa_url || w.doi || w.id),
      snippet: clip(abstractFromIndex(w.abstract_inverted_index), 700),
      year: w.publication_year ?? null,
      authors: (w.authorships ?? []).map((a) => a.author.display_name ?? "").filter(Boolean),
      venue: w.primary_location?.source?.display_name ?? null,
      doi: w.doi ? w.doi.replace(/^https?:\/\/doi\.org\//i, "") : null,
    }));
  }

  async function arxiv(query: string, max: number, signal: AbortSignal): Promise<SearchResult[]> {
    const strict = await arxivSearch(arxivQuery(query, "AND"), max, signal);
    if (strict.length >= Math.min(max, 3)) return strict;
    // Too few papers have every word: add the ones that match some, after them.
    const seen = new Set(strict.map((r) => r.url));
    const broad = await arxivSearch(arxivQuery(query, "OR"), max, signal);
    return [...strict, ...broad.filter((r) => !seen.has(r.url))].slice(0, max);
  }

  async function arxivSearch(searchQuery: string, max: number, signal: AbortSignal): Promise<SearchResult[]> {
    const res = await safeGet(`${ep.arxiv}/api/query?search_query=${encodeURIComponent(searchQuery)}&max_results=${max}`, { signal, allowLoopback, maxBytes: 4 * 1024 * 1024 });
    if (res.status < 200 || res.status >= 300) throw new AppError("engine_error", `arXiv answered HTTP ${res.status}.`);
    return tagBlocks(res.body.toString("utf8"), "entry").map((e) => {
      const text = (tag: string) => decodeXmlEntities(extractTag(e, tag) ?? "").replace(/\s+/g, " ").trim();
      const published = /^(\d{4})/.exec(text("published"))?.[1];
      return {
        title: text("title") || "(untitled)",
        url: arxivPdfUrl(text("id")),
        snippet: clip(text("summary"), 700),
        year: published ? Number(published) : null,
        authors: tagBlocks(e, "author").map((a) => decodeXmlEntities(extractTag(a, "name") ?? "").trim()).filter(Boolean),
        venue: "arXiv",
        doi: text("arxiv:doi") || null,
      };
    });
  }

  async function wikipedia(query: string, max: number, signal: AbortSignal): Promise<SearchResult[]> {
    const data = await getJson(`${ep.wikipedia}/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=${max}&srsearch=${encodeURIComponent(query)}`, WikiSearch, signal);
    return data.query.search.map((r) => ({
      title: r.title,
      url: `${ep.wikipedia}/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
      snippet: stripHtmlToText(r.snippet, 400),
      year: null,
      authors: [],
      venue: "Wikipedia",
      doi: null,
    }));
  }

  async function web(query: string, max: number, signal: AbortSignal): Promise<SearchResult[]> {
    const key = deps.braveKey();
    if (!key) throw new AppError("validation_failed", "Searching the whole web needs a free Brave Search key (Connections, Web research). Academic papers, preprints and Wikipedia work without one.");
    const data = await getJson(`${ep.brave}/res/v1/web/search?q=${encodeURIComponent(query)}&count=${max}`, BraveWeb, signal, { "x-subscription-token": key });
    return (data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: stripHtmlToText(r.description ?? "", 400), year: null, authors: [], venue: null, doi: null }));
  }

  return {
    sources: () => (deps.braveKey() ? ["scholar", "arxiv", "wikipedia", "web"] : ["scholar", "arxiv", "wikipedia"]),
    async search(source, query, max, signal) {
      if (source === "scholar") return scholar(query, max, signal);
      if (source === "arxiv") return arxiv(query, max, signal);
      if (source === "wikipedia") return wikipedia(query, max, signal);
      return web(query, max, signal);
    },
    async read(url, signal, maxChars = PAGE_TEXT_CHARS) {
      const res = await safeGet(url, { signal, allowLoopback, maxBytes: 20 * 1024 * 1024, headers: { accept: "text/html, application/pdf, text/plain;q=0.9, */*;q=0.1" } });
      if (res.status < 200 || res.status >= 300) throw new AppError("engine_error", `${new URL(res.url).hostname} answered HTTP ${res.status}.`);
      const type = res.contentType.toLowerCase();
      let kind: FetchedPage["kind"];
      let title: string | null = null;
      let text: string;
      if (type.includes("application/pdf") || looksLikePdf(res.body)) {
        if (res.truncated) throw new AppError("payload_too_large", "That PDF is larger than 20 MB.");
        const pdf = await extractPdfText(res.body, { signal });
        kind = "pdf";
        title = pdf.title;
        text = formatPdfText(pdf);
      } else if (type.includes("html") || type === "") {
        const html = decodePage(res.body, type);
        const t = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(html.slice(0, 50_000))?.[1];
        title = t ? htmlToText(t) : null;
        kind = "html";
        text = pageText(html);
      } else if (type.startsWith("text/") || type.includes("json") || type.includes("xml")) {
        kind = "text";
        text = decodePage(res.body, type);
      } else {
        throw new AppError("validation_failed", `That address is ${type.split(";")[0]}, not a page or PDF that can be read.`);
      }
      const cut = text.length > maxChars;
      return { url: res.url, title, kind, text: cut ? `${text.slice(0, maxChars)}\n… [page cut: ${text.length - maxChars} more characters]` : text, truncated: cut || res.truncated };
    },
  };
}
