/**
 * The layout of ordinary chat answers: plain paragraphs unless the user asks for a list, a table or steps. Asked by
 * the prompt, because a second model call would make every answer slower; code only takes out leftover decoration.
 */

const STRUCTURE_REQUEST = /\b(list|bullet|outline|headings?|sections?|table|steps|checklist|markdown|slides?|agenda)\b/i;
export const asksForStructure = (request: string): boolean => STRUCTURE_REQUEST.test(request);

export const CHAT_ANSWER_DIRECTIVE = [
  "Answer the way a knowledgeable person explains something to a colleague: in plain paragraphs, starting with the answer.",
  "Use a list only for steps done in order or for items the user will pick from, and a table only to compare several things on the same points. No headings, bold labels, emoji or closing summary unless the user asks for them.",
  "Put code, commands and file contents in code blocks.",
].join(" ");

const EMOJI = /\p{Extended_Pictographic}/u;
/** Emoji that decorate the start or the end of a line. Signs like ™ and © are text unless they are drawn as emoji. */
const LINE_EMOJI = /^(\s*(?:#{1,6}\s+|[-*+]\s+|\d{1,2}[.)]\s+)?(?:\*\*)?)(?:(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\u{FE0F})[\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]*)+\s*/gmu;
const TAIL_EMOJI = /[^\S\n]*(?:(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\u{FE0F})[\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]*)+[^\S\n]*$/gmu;
/** With more bold phrases than this, nothing stands out any more. */
const MAX_BOLD = 5;

/** Takes decoration out of a chat answer without touching a word. Code blocks stay as they are. */
export function tidyChatFormatting(reply: string, userText: string): string {
  const parts = reply.split(/(```[\s\S]*?(?:```|$))/);
  const prose = parts.filter((_, i) => i % 2 === 0).join("");
  const unbold = (prose.match(/\*\*[^*\n]+\*\*/g) ?? []).length > MAX_BOLD && !/\bbold\b|\*\*/i.test(userText);
  const keepEmoji = EMOJI.test(userText) || /\bemojis?\b/i.test(userText);
  const tidied = parts
    .map((part, i) => {
      if (i % 2 === 1) return part;
      let out = part;
      if (!keepEmoji) out = out.replace(LINE_EMOJI, "$1").replace(TAIL_EMOJI, "");
      // A divider needs blank lines around it: under a line of text, "---" makes that line a heading.
      out = out.replace(/\n[^\S\n]*\n[^\S\n]{0,3}(?:-{3,}|\*{3,}|_{3,})[^\S\n]*\n(?=[^\S\n]*(?:\n|$))/g, "\n");
      return unbold ? out.replace(/\*\*([^*\n]+)\*\*/g, "$1") : out;
    })
    .join("");
  // A reply that is only an emoji is an answer, not decoration.
  return tidied.trim() ? tidied : reply;
}
