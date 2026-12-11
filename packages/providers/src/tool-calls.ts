import { AppError, type ToolCall } from "@co/core";

interface PartialCall {
  id: string;
  name: string;
  args: string;
}

/** A tool call whose arguments could not be parsed even after repair. Reported to the model, never executed. */
export interface InvalidToolCall {
  readonly id: string;
  readonly name: string;
  readonly raw: string;
  readonly error: string;
}

export type AssembledToolCall = { readonly ok: true; readonly call: ToolCall } | { readonly ok: false; readonly invalid: InvalidToolCall };

/**
 * Assembles OpenAI-style streamed tool-call fragments by `index` (research 4.2).
 * Arguments are parsed only once the stream says the calls are complete. Malformed JSON, the most common
 * small-model tool failure, is repaired where that is unambiguous and otherwise reported as an invalid call,
 * so one bad call costs the model a retry instead of failing the whole step (MCP 2025-11-25: input errors are
 * returned to the model as tool execution errors).
 */
export class ToolCallAccumulator {
  readonly #calls = new Map<number, PartialCall>();

  add(fragment: { index: number; id?: string | undefined; name?: string | undefined; arguments?: string | undefined }): void {
    const existing = this.#calls.get(fragment.index) ?? { id: "", name: "", args: "" };
    this.#calls.set(fragment.index, {
      id: fragment.id ?? existing.id,
      name: existing.name + (fragment.name ?? ""),
      args: existing.args + (fragment.arguments ?? ""),
    });
  }

  get size(): number {
    return this.#calls.size;
  }

  finish(): AssembledToolCall[] {
    const calls = [...this.#calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]): AssembledToolCall => {
        const id = call.id || `call_${index}`;
        const parsed = parseArgumentsLenient(call.args);
        return parsed.ok
          ? { ok: true, call: { id, name: call.name, arguments: parsed.value } }
          : { ok: false, invalid: { id, name: call.name, raw: call.args, error: parsed.error } };
      });
    this.#calls.clear();
    return calls;
  }
}

/** Strict parse: throws on anything that isn't a JSON object. */
export function parseArguments(toolName: string, raw: string): Record<string, unknown> {
  if (raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new AppError("engine_error", `Model produced invalid JSON arguments for tool "${toolName}"`, { cause: err });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("engine_error", `Arguments for tool "${toolName}" must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Repairs the small, unambiguous defects small models produce: a Markdown code fence around the JSON, trailing
 * commas before a closing bracket, and a single missing closing brace at the end. Anything else is left alone,
 * because guessing at a call's arguments could run a tool with a meaning the model never intended.
 */
export function repairJsonArguments(raw: string): string {
  let text = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) text = fenced[1]!.trim();
  text = removeTrailingCommas(text);
  const depth = unclosedBraceDepth(text);
  if (depth === 1) text += "}";
  return text;
}

/** Removes commas that directly precede `}` or `]`, outside string literals. */
function removeTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return out;
}

/** Open `{` count minus `}` count outside strings; -1 when the text is unbalanced the other way or a string is open. */
function unclosedBraceDepth(text: string): number {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (depth < 0) return -1;
  }
  return inString ? -1 : depth;
}

export function parseArgumentsLenient(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (raw.trim() === "") return { ok: true, value: {} };
  let firstError = "";
  for (const candidate of [raw, repairJsonArguments(raw)]) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch (err) {
      firstError ||= err instanceof Error ? err.message : String(err);
      continue;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, error: "arguments must be a JSON object" };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  }
  return { ok: false, error: `arguments were not valid JSON (${firstError})` };
}
