/**
 * Splits a server-sent-events buffer into complete frames. Returns each frame's joined `data:` payload
 * and the unfinished remainder to keep for the next chunk. Handles \n and \r\n line endings.
 */
export function drainSseFrames(buffer: string): { data: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, "\n");
  const frames = normalized.split("\n\n");
  const rest = frames.pop() ?? "";
  const data: string[] = [];
  for (const frame of frames) {
    const lines = frame.split("\n").filter((l) => l.startsWith("data:"));
    if (lines.length === 0) continue; // comments / keep-alives
    data.push(lines.map((l) => l.slice(5).replace(/^ /, "")).join("\n"));
  }
  return { data, rest };
}

/** Parses JSON payloads, dropping malformed ones instead of failing the whole stream. */
export function parseJsonFrames(data: readonly string[]): unknown[] {
  const out: unknown[] = [];
  for (const d of data) {
    try {
      out.push(JSON.parse(d));
    } catch {
      // a corrupt frame is skipped; the next valid frame carries on
    }
  }
  return out;
}
