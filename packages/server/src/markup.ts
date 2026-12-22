/**
 * Linear scans over untrusted markup (email HTML, RSS/Atom feeds). A lazy regex such as /<x>([\s\S]*?)<\/x>/ rescans
 * to the end of the input for every unclosed opening tag, which is quadratic on hostile input. These use indexOf
 * and only move forward.
 */

/** Lower case for A-Z only. toLowerCase() makes "İ" two characters long, which would shift every position after it. */
const asciiLower = (s: string): string => s.replace(/[A-Z]+/g, (c) => c.toLowerCase());

const isWordChar = (c: string | undefined) => c !== undefined && /\w/.test(c);

/** Where the next `<tag` opening starts at or after `from` in lower-cased text, honouring a name boundary. */
function nextOpening(lower: string, tag: string, from: number, attrs: "word" | "space"): number {
  const open = `<${tag}`;
  for (let at = lower.indexOf(open, from); at >= 0; at = lower.indexOf(open, at + open.length)) {
    const next = lower[at + open.length];
    if (attrs === "word" ? !isWordChar(next) : next === ">" || (next !== undefined && /\s/.test(next))) return at;
  }
  return -1;
}

/** The next closing `</tag …>` at or after `from`: where it starts and the index just past it, or null. */
function nextClosing(lower: string, tag: string, from: number): { start: number; end: number } | null {
  const close = `</${tag}`;
  for (let at = lower.indexOf(close, from); at >= 0; at = lower.indexOf(close, at + close.length)) {
    if (isWordChar(lower[at + close.length])) continue;
    const gt = lower.indexOf(">", at + close.length);
    return gt < 0 ? null : { start: at, end: gt + 1 };
  }
  return null;
}

/**
 * Bodies of every <tag …>…</tag> block, in order. `attrs`: "word" allows any non-word character after the name
 * (like a regex \b), "space" only ">" or whitespace.
 */
export function tagBlocks(xml: string, tag: string, attrs: "word" | "space" = "word"): string[] {
  const lower = asciiLower(xml);
  const name = tag.toLowerCase();
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const start = nextOpening(lower, name, from, attrs);
    if (start < 0) break;
    const gt = lower.indexOf(">", start);
    if (gt < 0) break;
    const close = nextClosing(lower, name, gt + 1);
    if (!close) break; // nothing closes this one, so nothing later can close either
    out.push(xml.slice(gt + 1, close.start));
    from = close.end;
  }
  return out;
}

/** Replaces every <tag>…</tag> block with a space; an unclosed one is dropped through the end. */
export function removeTagBlocks(html: string, tag: string): string {
  const lower = asciiLower(html);
  const name = tag.toLowerCase();
  let out = "";
  let from = 0;
  for (;;) {
    const start = nextOpening(lower, name, from, "word");
    if (start < 0) return out + html.slice(from);
    out += `${html.slice(from, start)} `;
    const close = nextClosing(lower, name, start + name.length + 1);
    if (!close) return out;
    from = close.end;
  }
}

/** Replaces each <![CDATA[…]]> with its contents. */
export function unwrapCdata(text: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const start = text.indexOf("<![CDATA[", from);
    if (start < 0) return out + text.slice(from);
    const end = text.indexOf("]]>", start + 9);
    if (end < 0) return out + text.slice(from);
    out += text.slice(from, start) + text.slice(start + 9, end);
    from = end + 3;
  }
}

/**
 * HTML is cut to this many characters before it is converted: callers show the model only a few thousand, and the
 * cap keeps a hostile multi-megabyte page from holding the event loop.
 */
export const MAX_HTML_CHARS = 200_000;

/** The named entities that show up in real email HTML; numeric ones are decoded generically. */
const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", zwnj: "", zwj: "",
  euro: "€", pound: "£", yen: "¥", cent: "¢", copy: "©", reg: "®", trade: "™",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…", mdash: "—", ndash: "–", bull: "•", middot: "·",
};

/** Readable text from an HTML email or web page: no tags, scripts or styles, entities decoded, blank runs collapsed. */
export function htmlToText(html: string): string {
  const capped = html.slice(0, MAX_HTML_CHARS);
  return removeTagBlocks(removeTagBlocks(removeTagBlocks(capped, "script"), "style"), "head")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, "\n")
    // [^<>] ends each attempt at the next "<", so a run of unclosed "<" is linear, not quadratic.
    .replace(/<[^<>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, ent: string) => {
      if (ent[0] === "#") {
        const code = ent[1]?.toLowerCase() === "x" ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[ent.toLowerCase()] ?? m;
    })
    // Trailing blanks per line, without a backtracking regex over long runs of spaces.
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

