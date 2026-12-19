import { significantFigures } from "./writing-checks.ts";

/**
 * Whether a reply states checkable facts that came from nowhere but the model's memory (ADR-0027). Local models recall
 * obscure facts poorly and say them just as confidently, so such a reply gets one line and an offer to look it up.
 * It is decided by code and kept strict: a line under every message would soon be ignored.
 */

/** Requests about the user's own text, or for code: what comes out isn't a claim about the world. */
const OWN_TEXT = /\b(?:translate|translation|rewrite|rephrase|reword|paraphrase|proofread|shorten|summari[sz]e|reformat|(?:fix|correct|improve|polish|edit|format|simplify) (?:this|the|my|these|it))\b/i;
const CODE = /\b(?:code|function|script|regex|sql|query|class|bug|compile|typescript|javascript|python|html|css|bash|powershell)\b/i;
/** Invention on request: names in a story or a list of ideas aren't facts. */
const INVENTED = /\b(?:story|poem|brainstorm|ideas?|imagine|pretend|role-?play|slogans?|names? for|fictional|made-up|joke)\b/i;
const QUESTION = /\?|^\s*(?:who|what|when|where|which|whose|how|why|is|are|was|were|did|does|do|has|have|tell me about|name|list)\b/i;

const WORD = String.raw`\p{Lu}[\p{L}\p{M}'’-]+`;
/** A capitalised word that doesn't start a sentence, a line or a list item; with the capitalised words after it. */
const NAME = new RegExp(String.raw`(?<=[\p{Ll}\p{N},;)] (?:["“(])?)${WORD}(?:(?: (?:of|the|de|van|von|der|da|di|la))* ${WORD})*`, "gu");
const COMMON = /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|English|Markdown|Internet|OK|AI)$/;

/** Names in the reply that the user didn't write themselves. */
function newNames(reply: string, userText: string): string[] {
  const own = userText.toLowerCase();
  return [...new Set([...reply.matchAll(NAME)].map((m) => m[0]))].filter((n) => !COMMON.test(n) && !own.includes(n.toLowerCase()));
}

export function restsOnMemory(reply: string, request: string, userText: string): boolean {
  if (OWN_TEXT.test(request) || CODE.test(request) || INVENTED.test(request)) return false;
  const text = reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/[*_#>]/g, "")
    .replace(/^\s*(?:[-•]|\d{1,3}[.)])\s+/gm, "\n");
  if (significantFigures(text, userText).length > 0) return true;
  const names = newNames(text, userText);
  return names.some((n) => n.includes(" ")) || (names.length > 0 && QUESTION.test(request));
}
