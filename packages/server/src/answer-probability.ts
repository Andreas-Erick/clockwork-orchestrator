import type { ChatEvent, ChatMessage, ChatRequest } from "@co/core";

/**
 * Asks a question with fixed answers and reads how likely each one is from the model's first token, instead of
 * letting it write. One short call, and the result can be thresholded and calibrated.
 */
export type ChatCall = (request: ChatRequest, signal: AbortSignal) => AsyncIterable<ChatEvent>;

export interface OptionReading<T extends string> {
  readonly probabilities: Readonly<Record<T, number>>;
  /** False when the engine returned no probabilities, so the one word it wrote counts as certain. */
  readonly measured: boolean;
}

const TOP_TOKENS = 10;
/** Less than this on the allowed answers together means the model wasn't answering the question. */
const MIN_MASS = 0.2;
const normal = (token: string) => token.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export async function readOption<T extends string>(
  chat: ChatCall,
  request: { model: string; messages: readonly ChatMessage[]; numCtx?: number; keepAlive?: string; canThink: boolean },
  options: readonly T[],
  signal: AbortSignal,
): Promise<OptionReading<T> | null> {
  let text = "";
  let top: readonly { token: string; logprob: number }[] = [];
  for await (const ev of chat(
    {
      model: request.model,
      messages: request.messages,
      temperature: 0,
      maxTokens: 1,
      logprobs: true,
      topLogprobs: TOP_TOKENS,
      ...(request.numCtx !== undefined ? { numCtx: request.numCtx } : {}),
      ...(request.keepAlive ? { keepAlive: request.keepAlive } : {}),
      ...(request.canThink ? { think: false } : {}),
    },
    signal,
  )) {
    if (ev.type === "text") text += ev.delta;
    else if (ev.type === "usage") top = ev.usage.firstTokenOptions ?? top;
  }
  const mass = new Map<T, number>(options.map((o) => [o, 0]));
  for (const t of top) {
    const hit = options.find((o) => normal(o) === normal(t.token));
    if (hit !== undefined) mass.set(hit, mass.get(hit)! + Math.exp(t.logprob));
  }
  const total = [...mass.values()].reduce((a, b) => a + b, 0);
  if (top.length > 0) return total < MIN_MASS ? null : { probabilities: toRecord(options, (o) => mass.get(o)! / total), measured: true };
  const written = options.find((o) => normal(o) === normal(text));
  return written === undefined ? null : { probabilities: toRecord(options, (o) => (o === written ? 1 : 0)), measured: false };
}

function toRecord<T extends string>(options: readonly T[], value: (o: T) => number): Record<T, number> {
  const out: Partial<Record<T, number>> = {};
  for (const o of options) out[o] = value(o);
  return out as Record<T, number>;
}

/** P(yes) for a question about a passage. The passage comes first, so several questions about it share the cache. */
export async function readYes(
  chat: ChatCall,
  request: { model: string; prefix?: readonly ChatMessage[]; prompt: string; numCtx?: number; keepAlive?: string; canThink: boolean },
  signal: AbortSignal,
): Promise<number | null> {
  const { prefix = [], prompt, ...rest } = request;
  const reading = await readOption(chat, { ...rest, messages: [...prefix, { role: "user", content: prompt }] }, ["yes", "no"], signal);
  return reading ? reading.probabilities.yes : null;
}
