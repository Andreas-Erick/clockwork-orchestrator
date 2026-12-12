import type { VoiceStats } from "@co/core";

/**
 * The user's writing voice (ADR-0013): measured in code from their own samples, described in words they can edit,
 * and shown to the model as short excerpts. After a reply in "My voice", stock phrasing is caught by code and one
 * rewrite is asked for. Everything stays in the local database.
 */


/** Stock phrasing that marks text as generated; checked after "My voice" replies and in the Writing Bench samples. */
export const STOCK_PHRASES: readonly string[] = [
  "delve",
  "tapestry",
  "in today's",
  "fast-paced",
  "rapidly evolving",
  "digital landscape",
  "ever-evolving",
  "it is important to note",
  "it's important to note",
  "it is worth noting",
  "multitude of",
  "plethora",
  "pivotal",
  "game-changer",
  "embark on",
  "navigate the complexities",
  "in conclusion,",
  "furthermore,",
  "moreover,",
  "i hope this email finds you well",
  "please don't hesitate to",
  "i trust this message",
  "unlock the",
  "elevate your",
  "a testament to",
  "seamless",
];

const SENTENCE_END = /(?<=[.!?])\s+(?=["'“(]?[A-Z0-9])/;
const CONTRACTION = /\b\w+['’](?:t|s|re|ve|ll|d|m)\b/gi;
const EMOJI = /\p{Extended_Pictographic}/u;
/** Distinctive spelling endings only: -our/-or in the colour family, and -ise/-ize verbs. */
const BRITISH = /\b\w*(?:avour|olour|onour|abour|umour|eighbour|ehaviour|ise|ised|ises|ising|isation|yse|ysed|ysing)\b/gi;
const AMERICAN = /\b\w*(?:avor|olor|onor|abor|umor|eighbor|ehavior|ize|ized|izes|izing|ization|yze|yzed|yzing)\b/gi;
/** Words with those endings in both spellings. */
const SPELLING_NOISE = new Set([
  "rise", "arise", "wise", "otherwise", "likewise", "advise", "advised", "devise", "revise", "revised", "supervise", "exercise", "exercised",
  "surprise", "surprised", "promise", "promised", "noise", "precise", "concise", "expertise", "enterprise", "premise", "franchise", "merchandise",
  "compromise", "compromised", "disguise", "televise", "improvise", "despise", "comprise", "comprised", "praise", "praised", "raise", "raised",
  "poise", "cruise", "bruise", "size", "sized", "prize", "seize", "seized", "capsize",
]);

const words = (t: string) => t.match(/[\p{L}\p{N}'’-]+/gu) ?? [];

/** Sentences of a text, ignoring quoted reply lines and blank lines. */
export function sentences(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .flatMap((para) => para.replace(/\s*\n\s*/g, " ").split(SENTENCE_END))
    .map((s) => s.trim())
    .filter((s) => words(s).length >= 2);
}

const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round1 = (x: number) => Math.round(x * 10) / 10;

function topLines(lines: readonly string[], min = 2, max = 3): string[] {
  const counts = new Map<string, number>();
  for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
  return [...counts.entries()]
    .filter(([, n]) => n >= min || lines.length <= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([l]) => l);
}

/** "Hi Marcus," → "Hi <name>,"; "Dear Dr. Ortiz," → "Dear <name>,". Only short first lines that look like greetings. */
export function greetingOf(text: string): string | null {
  const first = text.trim().split("\n")[0]?.trim() ?? "";
  const m = /^(hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^,!\n]{0,40}([,!])?$/i.exec(first);
  if (!m) return null;
  const word = first.slice(0, m[1]!.length);
  return `${word}${first.length > m[1]!.length + 1 ? " <name>" : ""}${m[2] ?? ""}`;
}

const SIGN_OFF = /^(best|kind regards|regards|best regards|warm regards|thanks|thank you|many thanks|cheers|all the best|talk soon|speak soon|sincerely|yours)\b[^.?]{0,20}[,!.]?$/i;
/** A short line that reads as a name ("Andreas", "A.", "Andreas Erick"). */
const NAME_LINE = /^[\p{Lu}][\p{L}.'’-]*(?:\s[\p{Lu}][\p{L}.'’-]*){0,2}$/u;

/** Where the closing starts: the sign-off line ("Best,", "Thanks!") among the last three lines, or -1. */
function signOffIndex(lines: readonly string[]): number {
  for (let i = Math.max(0, lines.length - 3); i < lines.length; i++) if (SIGN_OFF.test(lines[i]!)) return i;
  return -1;
}

/** The closing as written: the sign-off and, when one follows, the name under it ("Best,\nAndreas"). */
export function signOffOf(text: string): string | null {
  const lines = text.trim().split("\n").map((l) => l.trim()).filter(Boolean);
  const i = signOffIndex(lines);
  if (i < 0) return null;
  const name = lines[i + 1];
  return name && NAME_LINE.test(name) ? `${lines[i]}\n${name}` : lines[i]!;
}

/** The body of a message: without a greeting line and the closing, which would otherwise count as tiny sentences. */
export function bodyOf(text: string): string {
  let lines = text.trim().split("\n");
  if (greetingOf(text)) lines = lines.slice(1);
  const trimmed = lines.map((l) => l.trim());
  const nonEmpty = trimmed.map((l, idx) => ({ l, idx })).filter((x) => x.l);
  const k = signOffIndex(nonEmpty.map((x) => x.l));
  if (k >= 0) lines = lines.slice(0, nonEmpty[k]!.idx);
  return lines.join("\n").trim();
}

export function measureVoice(samples: readonly string[]): VoiceStats {
  const texts = samples.map((s) => s.trim()).filter(Boolean);
  const all = texts.join("\n\n");
  const bodies = texts.map(bodyOf);
  const sents = bodies.flatMap(sentences);
  const lengths = sents.map((s) => words(s).length);
  const avg = mean(lengths);
  const stdev = Math.sqrt(mean(lengths.map((l) => (l - avg) ** 2)));
  const wordCount = words(all).length;
  const per100Sentences = (n: number) => (sents.length ? round1((n * 100) / sents.length) : 0);
  const paragraphs = bodies.flatMap((t) => t.split(/\n{2,}/)).filter((p) => sentences(p).length > 0);
  const british = (all.match(BRITISH) ?? []).filter((w) => !SPELLING_NOISE.has(w.toLowerCase())).length;
  const american = (all.match(AMERICAN) ?? []).filter((w) => !SPELLING_NOISE.has(w.toLowerCase())).length;
  return {
    samples: texts.length,
    words: wordCount,
    avgSentenceWords: round1(avg),
    sentenceWordsStdev: round1(stdev),
    contractionsPer100: wordCount ? round1(((all.match(CONTRACTION) ?? []).length * 100) / wordCount) : 0,
    exclamationsPer100Sentences: per100Sentences(sents.filter((s) => s.endsWith("!")).length),
    questionsPer100Sentences: per100Sentences(sents.filter((s) => s.endsWith("?")).length),
    dashesPer100Sentences: per100Sentences((all.match(/\s[–—]\s|—/g) ?? []).length),
    avgParagraphSentences: round1(mean(paragraphs.map((p) => sentences(p).length))),
    spelling: british >= 2 && british > american * 2 ? "british" : american >= 2 && american > british * 2 ? "american" : "unclear",
    greetings: topLines(texts.map(greetingOf).filter((g): g is string => g !== null)),
    signOffs: topLines(texts.map(signOffOf).filter((g): g is string => g !== null)),
    usesEmoji: EMOJI.test(all),
  };
}

/** The measured style as plain rules the model can follow. */
export function styleRules(s: VoiceStats): string[] {
  const rules: string[] = [];
  const len = s.avgSentenceWords;
  rules.push(`Sentences average about ${Math.round(len)} words${s.sentenceWordsStdev >= 7 ? ", mixing short and long ones" : s.sentenceWordsStdev > 0 && s.sentenceWordsStdev < 4 ? ", fairly even in length" : ""}.`);
  if (s.contractionsPer100 >= 1.5) rules.push("Uses contractions freely (I'm, don't, it's).");
  else if (s.contractionsPer100 < 0.4 && s.words > 150) rules.push("Rarely uses contractions.");
  if (s.exclamationsPer100Sentences >= 8) rules.push("Uses exclamation marks now and then.");
  else if (s.exclamationsPer100Sentences === 0 && s.words > 150) rules.push("Never uses exclamation marks.");
  if (s.dashesPer100Sentences >= 10) rules.push("Uses dashes for asides.");
  else if (s.dashesPer100Sentences === 0 && s.words > 300) rules.push("Doesn't use dashes for asides.");
  if (s.avgParagraphSentences > 0) rules.push(`Paragraphs run about ${Math.max(1, Math.round(s.avgParagraphSentences))} sentence${Math.round(s.avgParagraphSentences) === 1 ? "" : "s"}.`);
  if (s.spelling !== "unclear") rules.push(`Uses ${s.spelling === "british" ? "British" : "American"} spelling.`);
  if (s.greetings.length) rules.push(`Opens emails with: ${s.greetings.map((g) => `"${g}"`).join(" or ")}.`);
  if (s.signOffs.length) rules.push(`Signs off with: ${s.signOffs.map((g) => g.split("\n").map((x) => `"${x}"`).join(" then ")).join(", or ")}. Use that name; never a placeholder like [Your Name].`);
  if (!s.usesEmoji) rules.push("No emoji.");
  return rules;
}

/**
 * A few short, representative passages to show the model: paragraphs of 120–600 characters whose sentence length
 * is closest to the writer's average, at most one per sample, within a character budget.
 */
export function pickExcerpts(samples: readonly string[], stats: VoiceStats, budgetChars = 1_400, max = 3): string[] {
  const candidates = samples.flatMap((s, i) =>
    s
      .split(/\n{2,}/)
      .map((p) => p.replace(/\s*\n\s*/g, " ").trim())
      .filter((p) => p.length >= 120 && p.length <= 600 && !/^>/.test(p))
      .map((p) => ({ p, i, dist: Math.abs(mean(sentences(p).map((x) => words(x).length)) - stats.avgSentenceWords) })),
  );
  candidates.sort((a, b) => a.dist - b.dist || a.p.length - b.p.length);
  const out: string[] = [];
  const used = new Set<number>();
  let total = 0;
  for (const c of candidates) {
    if (out.length >= max || used.has(c.i) || total + c.p.length > budgetChars) continue;
    out.push(c.p);
    used.add(c.i);
    total += c.p.length;
  }
  return out;
}

export interface VoiceProfile {
  readonly stats: VoiceStats;
  /** The user's (or a model's) description of their voice, in their words. */
  readonly description: string;
  readonly excerpts: readonly string[];
}

/** The system instructions for "My voice". */
export function voiceDirective(p: VoiceProfile): string {
  return [
    "Write in the user's own voice, as described and shown below. Match their sentence length, register, greetings and sign-offs; don't copy the excerpts' content.",
    p.description.trim() ? `How they write:\n${p.description.trim()}` : "",
    `Measured from their writing:\n${styleRules(p.stats).map((r) => `- ${r}`).join("\n")}`,
    p.excerpts.length ? `Short excerpts of their writing (style only):\n${p.excerpts.map((e) => `<<<\n${e}\n>>>`).join("\n")}` : "",
    `Never use stock phrasing such as: ${STOCK_PHRASES.slice(0, 14).map((x) => `"${x}"`).join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Stock phrases present in a text (case-insensitive), in list order. */
export function findStockPhrases(text: string, phrases: readonly string[] = STOCK_PHRASES): string[] {
  const hay = text.toLowerCase().replace(/’/g, "'");
  return phrases.filter((p) => hay.includes(p));
}

/** Strips quoted history, forwarded headers and a trailing "--" signature from an email the user sent. */
export function ownTextOfSentEmail(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const l = line.trim();
    if (/^on .{3,120} wrote:$/i.test(l) || /^-{2,}\s*(original|forwarded) message\s*-{2,}$/i.test(l) || /^from: .+$/i.test(l) || l === "--" || l === "-- ") break;
    if (l.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
