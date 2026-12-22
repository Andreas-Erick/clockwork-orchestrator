import { pagesInText } from "./academic.ts";

/**
 * Writing checks for chat (ADR-0020). A writing request (an email, a summary, a piece of prose) gets a short
 * directive for that kind of text. After the reply, code checks what can be checked without a judge: the limits
 * the user stated (words, bullet points, paragraphs) and, for a summary of an attached document, figures and page
 * references that aren't in the document. One repair pass is asked for; whatever is left is reported, never hidden.
 */

export type WritingKind = "email" | "summary" | "prose";

const EMAIL = /\b(e-?mail|reply to|respond to|write back|draft (?:a |an )?(?:reply|response|message|note)|message to)\b/i;
const SUMMARY = /\b(summari[sz]e|summary|sum up|tl;?dr|key (?:points|findings|takeaways)|main points|overview of (?:this|the) (?:paper|document|pdf|report|article))\b/i;
const PROSE = /\b(write|draft|rewrite|compose|paragraph|essay|cover letter|statement|abstract|introduction|blog post|article|bio|letter|post)\b/i;
/** "What does this paper say?" about an attached document is a summary too. */
const ABOUT_ATTACHMENT = /\b(?:what (?:does|do) (?:this|the|it)\b.*\b(?:say|find|argue|show)|explain (?:this|the) (?:paper|document|pdf|report|article))/i;
/** Requests that are code or calculation, where prose rules don't apply. */
const NOT_PROSE = /\b(code|function|script|regex|sql|query|class|test|bug|compile|calculate|compute)\b/i;

/** What kind of writing a chat request asks for, or null when it isn't a writing request. */
export function detectWritingKind(request: string, hasAttachment: boolean): WritingKind | null {
  if (SUMMARY.test(request) || (hasAttachment && ABOUT_ATTACHMENT.test(request))) return "summary";
  if (NOT_PROSE.test(request)) return null;
  if (EMAIL.test(request)) return "email";
  if (PROSE.test(request)) return "prose";
  return null;
}

const DIRECTIVES: Readonly<Record<WritingKind, string>> = {
  email:
    "Writing an email: lead with the answer or the request, keep it short, and match the tone of the email being answered. " +
    "Use only facts, dates, times and commitments the user gave or that are in the email; never invent them. " +
    "Skip filler openers and closers. Give only the email text (with a subject line if it starts a new conversation).",
  summary:
    "Summarising: state only what the source says, in your own words. Keep every number, date, name and unit exactly as the source gives them, " +
    "and don't compute new figures unless asked. When the text has [page N] markers, cite pages as [page N]. " +
    "Put the main finding first, and say what the source doesn't cover instead of guessing.",
  prose:
    "Writing: match the audience, length and tone the user asked for. Prefer concrete, plain words and varied sentences, " +
    "with one idea per paragraph. Don't pad with filler or a closing summary of what you just said. Give only the requested text, without commentary around it.",
};

export const writingDirective = (kind: WritingKind): string => DIRECTIVES[kind];

// ---------- stated limits ----------

export interface WritingConstraints {
  readonly minWords?: number;
  readonly maxWords?: number;
  readonly bullets?: number;
  readonly paragraphs?: number;
}

const NUMBER_WORDS: Readonly<Record<string, number>> = { one: 1, a: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const N = String.raw`(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|a single|single|a)`;
const num = (s: string): number => (/single$/i.test(s) ? 1 : (NUMBER_WORDS[s.toLowerCase()] ?? Number(s)));

/** "Rewrite this email: …" names what follows as material, not as instructions. */
const INTRODUCES_MATERIAL = /\b(?:this|these|the following|below)\b[^:\n]{0,80}:/i;
/** A message this long carries material even when nothing introduces it. */
const LONG_REQUEST_CHARS = 1_500;

/** The user's own words in a request that also carries a text to work on: what comes before it, and a closing line after it. */
function instructionOf(request: string): string {
  const text = request.trim();
  const newline = text.indexOf("\n");
  const intro = INTRODUCES_MATERIAL.exec(text.slice(0, 500));
  const introEnd = intro ? intro.index + intro[0].length : -1;
  const end = introEnd > 0 ? introEnd : text.length > LONG_REQUEST_CHARS && newline > 0 ? newline : text.length;
  // With a single paragraph after the introduction, that paragraph is the material.
  const after = text.slice(end).trim().split(/\n\s*\n/);
  return after.length > 1 ? `${text.slice(0, end)}\n${after.at(-1)!}` : text.slice(0, end);
}

/** "1,500", "1.500" and "1 500" (with a fixed space) are one number; with a normal space it can't be told, so it is left out. */
const plainNumbers = (text: string): string =>
  text.replace(/(?<=\b\d{1,3})[,.\u00a0\u202f](?=\d{3}\b)/g, "").replace(/\b\d{1,3} \d{3}(?=[- ]words?\b)/gi, "");

/** Limits stated in a request: "under 120 words", "80–120 words", "about 200 words", "5 bullet points", "one paragraph". */
export function parseConstraints(message: string): WritingConstraints {
  const request = plainNumbers(instructionOf(message));
  const out: { minWords?: number; maxWords?: number; bullets?: number; paragraphs?: number } = {};
  const range = new RegExp(String.raw`\b(?:between\s+)?(\d{1,5})\s*(?:-|–|—|to|and)\s*(\d{1,5})\s+words\b`, "i").exec(request);
  const upTo = new RegExp(String.raw`\b(?:under|below|less than|fewer than|no more than|not more than|at most|max(?:imum)?|up to|within)\s+(\d{1,5})\s+words\b`, "i").exec(request);
  const atLeast = new RegExp(String.raw`\b(?:at least|more than|over|minimum(?: of)?)\s+(\d{1,5})\s+words\b`, "i").exec(request);
  const about = new RegExp(String.raw`\b(?:about|around|roughly|approximately|approx\.?|~)\s*(\d{1,5})\s+words\b`, "i").exec(request);
  const plainMatch = /\b(\d{1,5})[- ]words?\b/i.exec(request);
  // "a 200-word summary"; "these 3 words" is about something else.
  const plain = plainMatch && Number(plainMatch[1]) >= 20 ? plainMatch : null;
  if (range) {
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (b >= a) Object.assign(out, { minWords: a, maxWords: b });
  } else if (upTo) out.maxWords = Number(upTo[1]);
  else if (atLeast) out.minWords = Number(atLeast[1]);
  else if (about ?? plain) {
    const n = Number((about ?? plain)![1]);
    // "about 200 words" or "a 200-word summary": a quarter either way is still about right.
    Object.assign(out, { minWords: Math.floor(n * 0.75), maxWords: Math.ceil(n * 1.25) });
  }
  const bullets = new RegExp(String.raw`\b${N}\s+(?:short\s+|key\s+)?bullet(?:\s*points?|s)?\b`, "i").exec(request);
  if (bullets) out.bullets = num(bullets[1]!);
  const paragraphs = new RegExp(String.raw`\b${N}\s+(?:short\s+)?paragraphs?\b`, "i").exec(request);
  if (paragraphs) out.paragraphs = num(paragraphs[1]!);
  for (const k of ["minWords", "maxWords", "bullets", "paragraphs"] as const) {
    const v = out[k];
    if (v !== undefined && (!Number.isFinite(v) || v <= 0 || v > 20_000)) delete out[k];
  }
  return out;
}

export const hasConstraints = (c: WritingConstraints): boolean => Object.keys(c).length > 0;

/** The constraints in plain words, for the receipt. */
export function describeConstraints(c: WritingConstraints): string[] {
  const out: string[] = [];
  if (c.minWords !== undefined && c.maxWords !== undefined) out.push(`${c.minWords}–${c.maxWords} words`);
  else if (c.maxWords !== undefined) out.push(`at most ${c.maxWords} words`);
  else if (c.minWords !== undefined) out.push(`at least ${c.minWords} words`);
  if (c.bullets !== undefined) out.push(`${c.bullets} bullet point${c.bullets === 1 ? "" : "s"}`);
  if (c.paragraphs !== undefined) out.push(`${c.paragraphs} paragraph${c.paragraphs === 1 ? "" : "s"}`);
  return out;
}

const FENCE = /```[\s\S]*?```/g;
const BULLET_LINE = /^\s{0,3}(?:[-*+•]|\d{1,3}[.)])\s+\S/;
const HEADING_LINE = /^\s{0,3}(?:#{1,6}\s|\*\*[^*]+\*\*:?\s*$)/;

/** The reply as the reader sees it: no code blocks, no Markdown headings. */
function prose(text: string): string[] {
  return text.replace(FENCE, "").split("\n");
}

export function countWords(text: string): number {
  return (
    prose(text)
      .filter((l) => !HEADING_LINE.test(l))
      .map((l) => l.replace(/^\s{0,3}(?:[-*+•]|\d{1,3}[.)])\s+/, ""))
      .join(" ")
      .match(/[\p{L}\p{N}][\p{L}\p{N}'’.-]*/gu)?.length ?? 0
  );
}

export const countBullets = (text: string): number => prose(text).filter((l) => BULLET_LINE.test(l)).length;

/** Blocks of prose separated by blank lines; headings and bullet lists don't count. */
export function countParagraphs(text: string): number {
  return prose(text)
    .join("\n")
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter((b) => b && !b.split("\n").every((l) => HEADING_LINE.test(l) || BULLET_LINE.test(l) || !l.trim())).length;
}

export interface WritingProblem {
  readonly kind: "too_long" | "too_short" | "bullet_count" | "paragraph_count" | "figure_not_in_source" | "page_not_in_source";
  readonly detail: string;
}

export function checkConstraints(reply: string, c: WritingConstraints): WritingProblem[] {
  const problems: WritingProblem[] = [];
  const words = countWords(reply);
  if (c.maxWords !== undefined && words > c.maxWords) problems.push({ kind: "too_long", detail: `It has ${words} words; the limit asked for is ${c.maxWords}.` });
  if (c.minWords !== undefined && words < c.minWords) problems.push({ kind: "too_short", detail: `It has ${words} words; at least ${c.minWords} were asked for.` });
  if (c.bullets !== undefined) {
    const n = countBullets(reply);
    if (n !== c.bullets) problems.push({ kind: "bullet_count", detail: `It has ${n} bullet point${n === 1 ? "" : "s"}; ${c.bullets} were asked for.` });
  }
  if (c.paragraphs !== undefined) {
    const n = countParagraphs(reply);
    if (n !== c.paragraphs) problems.push({ kind: "paragraph_count", detail: `It has ${n} paragraph${n === 1 ? "" : "s"}; ${c.paragraphs} ${c.paragraphs === 1 ? "was" : "were"} asked for.` });
  }
  return problems;
}

// ---------- figures and pages against the source ----------

/**
 * Figures worth checking: anything with a decimal, a percent sign, a currency, a thousands separator, or at least
 * two digits. Lone small integers ("3 benchmarks") are too often counts the writer made, so they are skipped.
 */
const FIGURE = /(?<![\p{L}\p{N}.,])(?:[$€£¥]\s?)?\d{1,3}(?:[,.]\d{3})+(?:[.,]\d+)?%?|(?<![\p{L}\p{N}.,])(?:[$€£¥]\s?)?\d+(?:[.,]\d+)?\s?%?/gu;
const PAGE_REF = /\[(?:page|p\.)\s*(\d{1,4})\]|\bpages?\s+(\d{1,4})\b|\bp\.\s*(\d{1,4})\b/gi;

/** A figure's digits in one canonical form: "1,200" and "1.200" → "1200"; "61.0%" → "61.0". */
function canonical(figure: string): string {
  let s = figure.replace(/[$€£¥%\s]/g, "");
  // A comma or dot followed by exactly three digits is a thousands separator; otherwise it's a decimal point.
  s = s.replace(/[,.](?=\d{3}(?:\D|$))/g, "");
  return s.replace(",", ".");
}

function figuresIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(FIGURE)) out.add(canonical(m[0]));
  return out;
}

const isSignificant = (raw: string): boolean => /[.%$€£¥]/.test(raw) || /\d[,.]\d{3}/.test(raw) || canonical(raw).replace(/\D/g, "").length >= 2;

/** Figures worth checking in a text that `known` doesn't contain, as written. */
export function significantFigures(text: string, known: string): string[] {
  const allowed = figuresIn(known);
  return [...new Set([...text.matchAll(FIGURE)].map((m) => m[0].trim()).filter((raw) => isSignificant(raw) && !allowed.has(canonical(raw)) && !allowed.has(canonical(raw).replace(/\.0+$/, ""))))];
}

/** Figures and page references in a summary that the source (or the user's own request) doesn't contain. */
export function checkAgainstSource(reply: string, source: string, request: string): WritingProblem[] {
  const pages = new Set(pagesInText(source));
  const body = reply.replace(FENCE, "");
  // Page references are checked as pages, not as figures; list numbering isn't a figure either.
  const withoutPages = body.replace(PAGE_REF, " ").replace(/^\s{0,3}\d{1,3}[.)]\s/gm, " ").replace(/\[\d{1,3}(?:[,–-]\s*\d{1,3})*\]/g, " ");
  const problems: WritingProblem[] = [];
  const unknown = significantFigures(withoutPages, `${source}\n${request}`);
  if (unknown.length) {
    problems.push({ kind: "figure_not_in_source", detail: `These figures aren't in the document: ${unknown.slice(0, 8).join(", ")}${unknown.length > 8 ? ", …" : ""}.` });
  }
  if (pages.size) {
    const missing = new Set<number>();
    for (const m of body.matchAll(PAGE_REF)) {
      const p = Number(m[1] ?? m[2] ?? m[3]);
      if (!pages.has(p)) missing.add(p);
    }
    if (missing.size) {
      problems.push({ kind: "page_not_in_source", detail: `It cites page ${[...missing].join(", ")}, which the document doesn't have (pages ${[...pages].join(", ")}).` });
    }
  }
  return problems;
}

/** The repair request: what's wrong, and what to keep. */
export function writingRepairPrompt(problems: readonly WritingProblem[]): string {
  const figures = problems.some((p) => p.kind === "figure_not_in_source" || p.kind === "page_not_in_source");
  return [
    "A check of your reply against the request found these problems:",
    ...problems.map((p) => `- ${p.detail}`),
    figures
      ? "Use only figures and page numbers that appear in the document. Correct or remove the others; if one is your own calculation, say so and show how it follows."
      : "",
    "Return ONLY the corrected full reply, with the same content and style otherwise.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
