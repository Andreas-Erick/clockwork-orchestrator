const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, fatal: 50 } as const;
export type LogLevel = keyof typeof LEVELS;

const SECRET_KEY = /^(pass(word)?|secret|authorization|cookie|api[-_]?key|((access|refresh|session|bearer|auth|id)[-_]?)?token)$/i;
const MAX_DEPTH = 6;

/** Recursively masks secret-looking keys. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return "[Truncated]";
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value instanceof Error) return serializeError(value, depth);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? "[REDACTED]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

function serializeError(err: Error, depth: number): Record<string, unknown> {
  return {
    name: err.name,
    message: err.message,
    ...("code" in err ? { code: (err as { code: unknown }).code } : {}),
    stack: err.stack,
    ...(err.cause !== undefined ? { cause: redact(err.cause, depth + 1) } : {}),
  };
}

export interface Logger {
  debug(event: string, context?: Record<string, unknown>): void;
  info(event: string, context?: Record<string, unknown>): void;
  warn(event: string, context?: Record<string, unknown>): void;
  error(event: string, context?: Record<string, unknown>): void;
  fatal(event: string, context?: Record<string, unknown>): void;
  child(fields: Record<string, unknown>): Logger;
}

/** Structured JSON lines on stderr: stdout stays free for machine output. */
export function createLogger(options: { level: LogLevel; domain: string; write?: (line: string) => void }, fields: Record<string, unknown> = {}): Logger {
  const write = options.write ?? ((line: string) => process.stderr.write(line + "\n"));
  const min = LEVELS[options.level];
  const emit = (level: LogLevel, event: string, context?: Record<string, unknown>) => {
    if (LEVELS[level] < min) return;
    // A log call must never throw into its caller: it often sits inside a catch block (http.ts sends the error
    // response right after logging). BigInt is stringified; a throwing getter or other failure degrades the line.
    const base = { timestamp: new Date().toISOString(), level: level.toUpperCase(), domain: options.domain, event };
    let line: string;
    try {
      line = JSON.stringify({ ...base, ...fields, ...(context ? { context: redact(context) } : {}) }, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    } catch (err) {
      line = JSON.stringify({ ...base, logSerializationError: String(err) });
    }
    try {
      write(line);
    } catch {
      // The sink itself failed (EPIPE after the parent closed): nothing useful left to do.
    }
  };
  return {
    debug: (e, c) => emit("debug", e, c),
    info: (e, c) => emit("info", e, c),
    warn: (e, c) => emit("warn", e, c),
    error: (e, c) => emit("error", e, c),
    fatal: (e, c) => emit("fatal", e, c),
    child: (more) => createLogger(options, { ...fields, ...more }),
  };
}
