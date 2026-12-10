import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";

/**
 * The desktop app's persistent log: a packaged Windows GUI app has no console, so without this every server
 * line (including fatal crashes) and every main/renderer failure is lost, leaving a bug report with nothing
 * to attach. One active file plus one rotated predecessor keeps the folder under ~2 × maxBytes.
 *
 * Writes are synchronous on purpose: volume is low (startup, one line per chat turn or task, failures), and a
 * line written just before a crash must reach the disk.
 */
export interface LogFile {
  readonly file: string;
  /** Raw chunk, e.g. piped server stderr (already JSON lines from the server logger). */
  write(chunk: string | Uint8Array): void;
  /** One JSON line in the server's schema, for main-process events. */
  line(level: "INFO" | "WARN" | "ERROR" | "FATAL", event: string, context?: Record<string, unknown>): void;
}

export function openLogFile(options: { dir: string; name: string; maxBytes: number; mirror?: (chunk: string | Uint8Array) => void }): LogFile {
  const { dir, name, maxBytes } = options;
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.log`);
  const previous = path.join(dir, `${name}.1.log`);
  let size = 0;
  try {
    size = statSync(file).size;
  } catch {
    // No log yet.
  }

  const rotate = () => {
    try {
      renameSync(file, previous);
    } catch {
      // Nothing to rotate, or another process holds it: keep appending rather than lose lines.
    }
    size = 0;
  };
  if (size >= maxBytes) rotate();

  const write = (chunk: string | Uint8Array) => {
    options.mirror?.(chunk);
    const bytes = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
    if (size > 0 && size + bytes > maxBytes) rotate();
    try {
      appendFileSync(file, chunk);
      size += bytes;
    } catch {
      // Disk full or the folder vanished: logging must never take the app down.
    }
  };

  return {
    file,
    write,
    line(level, event, context) {
      let text: string;
      try {
        text = JSON.stringify({ timestamp: new Date().toISOString(), level, domain: "desktop", event, ...(context ? { context } : {}) });
      } catch (err) {
        text = JSON.stringify({ timestamp: new Date().toISOString(), level, domain: "desktop", event, logSerializationError: String(err) });
      }
      write(`${text}\n`);
    },
  };
}

/** Error → plain fields (an Error's own properties aren't enumerable, so JSON.stringify would drop them). */
export function errorFields(err: unknown): Record<string, unknown> {
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack, ...(err.cause !== undefined ? { cause: errorFields(err.cause) } : {}) };
  return { message: String(err) };
}
