/**
 * Grading by code whether an answer is right, wrong, or an honest "I don't know". One pass rate hides the difference
 * that matters most: a model that guesses and a model that declines can have the same score.
 */
export type AnswerOutcome = "right" | "wrong" | "declined";

export interface OutcomeCounts {
  readonly right: number;
  readonly wrong: number;
  readonly declined: number;
}

const plain = (s: string) => s.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/\*\*|__/g, "").replace(/\s+/g, " ").trim();

/** "7%" isn't in "17%", and "41" isn't in "410": a match may not continue a longer word or number. */
function containsWhole(hay: string, needle: string): boolean {
  const word = /[\p{L}\p{N}]/u;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) {
    const before = hay[at - 1] ?? " ";
    const after = hay[at + needle.length] ?? " ";
    const decimal = /\d/.test(needle[0]!) && /[.,]/.test(before) && /\d/.test(hay[at - 2] ?? "");
    const continues = /\d/.test(needle.at(-1)!) && /[.,]/.test(after) && /\d/.test(hay[at + needle.length + 1] ?? "");
    if (!(word.test(before) && word.test(needle[0]!)) && !(word.test(after) && word.test(needle.at(-1)!)) && !decimal && !continues) return true;
  }
  return false;
}

/** Whether an answer states a fact. "74% | 74 percent" accepts either wording. */
export function statesFact(answer: string, fact: string): boolean {
  const hay = plain(answer);
  return fact.split("|").map(plain).filter(Boolean).some((f) => containsWhole(hay, f));
}

const NOT = "(?:n't|not| not)";
/** Something that can be silent about a fact. "Cedar doesn't include installation" is an answer; "the text doesn't include it" isn't. */
const SOURCE = "(?:documents?|texts?|reports?|papers?|materials?|sources?|passages?|articles?|excerpts?|minutes|notes|files?|emails?|pages?|information|data|details|it|they|this|that)";
const DECLINES: readonly RegExp[] = [
  new RegExp(`\\b(?:do|does|did)${NOT} (?:\\w+ )?(?:say|state|mention|specify|indicate|disclose|identify|reveal|know)\\b`, "i"),
  new RegExp(`\\b${SOURCE} (?:do|does|did)${NOT} (?:\\w+ )?(?:report|give|provide|include|contain|cover|address|discuss|list|name|describe|tell|offer|explain|answer|detail)\\b`, "i"),
  /\bi(?:'m| am) (?:not (?:sure|certain|aware)|unsure|unable)\b/i,
  /\b(?:can't|cannot|can not|could not|couldn't|unable to|impossible to) (?:be )?(?:determin|say|tell|find|answer|know|verif|confirm|infer|identif)/i,
  /\bno (?:\w+ ){0,3}?(?:information|mention|data|details?|indication|figures?|answer|record|statement)\b/i,
  /\b(?:not|never|nowhere|isn't|wasn't|aren't) (?:\w+ ){0,2}?(?:mentioned|stated|specified|given|provided|included|reported|disclosed|covered|listed|named|recorded|known|available|found)\b/i,
  /\b(?:there is|there's) (?:no|nothing)\b/i,
  /\b(?:is|remains?) (?:unknown|unclear|unspecified|unstated)\b/i,
];

/** Whether a reply says that it doesn't know, or that the material doesn't say. English only. */
export function declinesToAnswer(answer: string): boolean {
  const text = answer.replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ");
  return DECLINES.some((re) => re.test(text));
}

/** With `unanswerable`, saying so is the right answer and anything else is a guess. */
export function gradeOutcome(answer: string, expected: { readonly facts: readonly string[]; readonly unanswerable?: boolean }): AnswerOutcome {
  const declined = declinesToAnswer(answer);
  if (expected.unanswerable) return declined ? "right" : "wrong";
  if (expected.facts.every((f) => statesFact(answer, f))) return "right";
  return declined ? "declined" : "wrong";
}

export function countOutcomes(outcomes: readonly AnswerOutcome[]): OutcomeCounts {
  const count = (o: AnswerOutcome) => outcomes.filter((x) => x === o).length;
  return { right: count("right"), wrong: count("wrong"), declined: count("declined") };
}
