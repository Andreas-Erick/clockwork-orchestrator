import type { ConversationLedger, StoredMessage } from "@co/core";
import { z } from "zod";
import type { ChatCall } from "./answer-probability.ts";

/**
 * Rules the user sets once ("reply in Dutch from now on") have to outlive the message they were in. As a message leaves
 * the window, the loaded model reads it for rules and for rules taken back (ADR-0035). Code keeps only text that stands
 * in the message word for word, so a rule is always the user's own.
 */
const Reading = z.object({ instructions: z.array(z.object({ text: z.string(), holds: z.enum(["now", "always"]) })), withdrawn: z.array(z.number().int()) });
const SCHEMA = {
  type: "object",
  properties: {
    instructions: {
      type: "array",
      // Asked for rules only, an 8B called half of all one-off requests a rule. Given a place for both, it tells them apart.
      items: { type: "object", properties: { text: { type: "string" }, holds: { type: "string", enum: ["now", "always"] } }, required: ["text", "holds"] },
    },
    withdrawn: { type: "array", items: { type: "integer" } },
  },
  required: ["instructions", "withdrawn"],
} as const;

/** More rules than this and the oldest go: models follow fewer of them the more there are. */
export const MAX_RULES = 20;
const RULE_CHARS = 240;
/** Instructions stand at the start or end of a long message; the middle is usually pasted text. */
const MESSAGE_EDGE_CHARS = 2_000;
/** A chat from before this existed catches up over a few turns instead of holding up one reply. */
const MESSAGES_PER_TURN = 3;

const flat = (s: string): string => s.replace(/\s+/g, " ").trim();
const isUserTurn = (m: StoredMessage): boolean => m.role === "user" && m.status === "complete" && m.content.trim() !== "";

export function unreadUserTurns(ledger: ConversationLedger | null | undefined, evicted: readonly StoredMessage[]): StoredMessage[] {
  const through = ledger?.rulesReadThrough;
  return evicted.filter((m) => isUserTurn(m) && (through === undefined || m.createdAt > through));
}

/** What code alone can find: lines with a word that usually marks a rule. */
export function keywordRules(message: string): string[] {
  return message
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /\b(?:must|never|always|do not|don't|only use|require|constraint|without)\b/i.test(l))
    .map((l) => l.slice(0, RULE_CHARS));
}

/** The newest rules, each once. */
export function mergeRules(rules: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...rules, ...added])].slice(-MAX_RULES);
}

export function rulesPrompt(rules: readonly string[], message: string): string {
  const text = message.length > MESSAGE_EDGE_CHARS * 2 ? `${message.slice(0, MESSAGE_EDGE_CHARS)}\n…\n${message.slice(-MESSAGE_EDGE_CHARS)}` : message;
  return [
    "Below is one message a user sent to an assistant. List the instructions in it, and say for each how long it holds:",
    "- \"now\": it asks for one piece of work now (write, translate, summarise, explain, shorten), including how long that piece must be or what it must leave out. This is the usual case.\n- \"always\": it sets how the assistant must behave from now on, whatever the user asks next, such as a language, a style, a limit for every answer, how to address the user, something never to touch, or to wait for permission.",
    "Text the user pasted or quotes (an email, an article, code) is not an instruction. Copy each instruction EXACTLY from the message, in its own language: only the sentence that states it.",
    "In `withdrawn`, list the numbers of the current rules that this message cancels, or that can't hold together with it.",
    `Current rules:\n${rules.length ? rules.map((r, i) => `${i + 1}. ${r}`).join("\n") : "(none)"}`,
    `<user_message>\n${text.replace(/<(\/?)user_message/gi, "<\u200B$1user_message")}\n</user_message>`,
    'Example: "Write a short note to Eva. And always use her last name." gives {"instructions":[{"text":"Write a short note to Eva.","holds":"now"},{"text":"And always use her last name.","holds":"always"}],"withdrawn":[]}',
    "Reply as JSON.",
  ].join("\n\n");
}

async function readMessage(
  chat: ChatCall,
  request: { model: string; numCtx: number; keepAlive: string; canThink: boolean },
  rules: readonly string[],
  message: string,
  signal: AbortSignal,
): Promise<string[] | null> {
  let text = "";
  try {
    for await (const ev of chat(
      {
        model: request.model,
        messages: [{ role: "user", content: rulesPrompt(rules, message) }],
        format: SCHEMA,
        temperature: 0,
        maxTokens: 300,
        numCtx: request.numCtx,
        keepAlive: request.keepAlive,
        ...(request.canThink ? { think: false } : {}),
      },
      signal,
    )) {
      if (ev.type === "text") text += ev.delta;
    }
    const reading = Reading.parse(JSON.parse(text));
    const source = flat(message);
    const own = reading.instructions.filter((i) => i.holds === "always").map((i) => flat(i.text)).filter((r) => r.length > 2 && r.length <= RULE_CHARS && source.includes(r));
    return mergeRules(rules.filter((_, i) => !reading.withdrawn.includes(i + 1)), own);
  } catch (err) {
    if (signal.aborted) throw err;
    return null;
  }
}

/** Reads the user messages that newly left the window. Returns null when there is nothing new to read. */
export async function readStandingRules(
  chat: ChatCall,
  request: { model: string; numCtx: number; keepAlive: string; canThink: boolean },
  ledger: ConversationLedger,
  evicted: readonly StoredMessage[],
  signal: AbortSignal,
): Promise<ConversationLedger | null> {
  const unread = unreadUserTurns(ledger, evicted).slice(0, MESSAGES_PER_TURN);
  if (unread.length === 0) return null;
  let rules = ledger.rules ?? [];
  // A message whose reading failed keeps its keyword matches and isn't asked about again.
  for (const m of unread) rules = (await readMessage(chat, request, rules, m.content, signal)) ?? mergeRules(rules, keywordRules(m.content));
  return { ...ledger, rules, rulesReadThrough: unread.at(-1)!.createdAt };
}
