import { AppError, type ToolCall } from "@co/core";

interface PartialCall {
  id: string;
  name: string;
  args: string;
}

/**
 * Assembles OpenAI-style streamed tool-call fragments by `index` (research 4.2).
 * Arguments are parsed only once the stream says the calls are complete.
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

  finish(): ToolCall[] {
    const calls = [...this.#calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => ({
        id: call.id || `call_${index}`,
        name: call.name,
        arguments: parseArguments(call.name, call.args),
      }));
    this.#calls.clear();
    return calls;
  }
}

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
