import { AppError } from "@co/core";

export const PROBE_TIMEOUT_MS = 800;
export const REQUEST_TIMEOUT_MS = 10_000;
/** Max wait for the first byte of a chat stream (covers model load, ~9 s for the 27B). */
export const FIRST_BYTE_TIMEOUT_MS = 120_000;

const REFUSED_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "ENOTFOUND", "EADDRNOTAVAIL"]);

function isConnectionRefused(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause = (err as Error & { cause?: { code?: string; errors?: { code?: string }[] } }).cause;
  if (REFUSED_CODES.has(cause?.code ?? "")) return true;
  return (cause?.errors ?? []).some((e) => REFUSED_CODES.has(e.code ?? ""));
}

/**
 * fetch with a mandatory timeout, linked to the caller's cancellation.
 * scope "full": the timeout also covers reading the body (small JSON replies).
 * scope "headers": the timeout ends once headers arrive (streams; idle time is guarded by readLines).
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  options: { timeoutMs: number; signal: AbortSignal; scope?: "full" | "headers" },
): Promise<Response> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new DOMException("timeout", "TimeoutError")), options.timeoutMs);
  const signal = AbortSignal.any([options.signal, timeout.signal]);
  try {
    const res = await fetch(url, { ...init, signal });
    if (options.scope === "headers") clearTimeout(timer);
    else void res.clone().arrayBuffer().catch(() => undefined).finally(() => clearTimeout(timer));
    return res;
  } catch (err) {
    clearTimeout(timer);
    if (options.signal.aborted) throw new AppError("aborted", "Request was cancelled", { cause: err });
    if (timeout.signal.aborted) {
      throw new AppError("timeout", `No response from ${new URL(url).host} within ${options.timeoutMs} ms`, { cause: err });
    }
    if (isConnectionRefused(err)) {
      throw new AppError("engine_unreachable", `Nothing is listening at ${new URL(url).host}`, { cause: err });
    }
    throw new AppError("engine_error", `Request to ${new URL(url).host} failed`, { cause: err });
  }
}

/** Most bytes one stream line, or one buffered response, may hold before we give up on the peer ([SEC-08]). */
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

/** Reads a response body as text, cancelling it once it passes maxBytes instead of buffering without limit. */
export async function readTextCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: "", truncated: false };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { text: text + decoder.decode(), truncated: true };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { text: text + decoder.decode(), truncated: false };
  } finally {
    reader.releaseLock();
  }
}

export async function readErrorBody(res: Response): Promise<string> {
  const { text } = await readTextCapped(res, 64 * 1024).catch(() => ({ text: "" }));
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && "error" in parsed) {
      const e = (parsed as { error: unknown }).error;
      if (typeof e === "string") return e;
      if (e && typeof e === "object" && "message" in e && typeof e.message === "string") return e.message;
    }
  } catch {
    // not JSON: fall through to raw text
  }
  return text.slice(0, 500) || `HTTP ${res.status}`;
}

export const STREAM_IDLE_TIMEOUT_MS = 90_000;

/** Splits a byte stream into lines. Cancels on the caller's signal or after idleMs without data. */
export async function* readLines(body: ReadableStream<Uint8Array>, signal: AbortSignal, idleMs = STREAM_IDLE_TIMEOUT_MS): AsyncGenerator<string> {
  const reader = body.getReader();
  let idleTimedOut = false;
  let idleTimer = setTimeout(onIdle, idleMs);
  function onIdle() {
    idleTimedOut = true;
    void reader.cancel().catch(() => undefined);
  }
  const decoder = new TextDecoder();
  const onAbort = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", onAbort, { once: true });
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      clearTimeout(idleTimer);
      if (done) break;
      idleTimer = setTimeout(onIdle, idleMs);
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > MAX_LINE_BYTES && buffer.indexOf("\n") < 0) {
        throw new AppError("engine_error", `The engine sent a line over ${MAX_LINE_BYTES / 1024 / 1024} MB`);
      }
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line.length > 0) yield line;
        newline = buffer.indexOf("\n");
      }
    }
    // A cancelled reader resolves with done:true rather than throwing.
    if (signal.aborted) throw new AppError("aborted", "Stream was cancelled");
    if (idleTimedOut) throw new AppError("timeout", `The engine sent nothing for ${idleMs / 1000} s`);
    buffer += decoder.decode();
    if (buffer.trim().length > 0) yield buffer;
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (signal.aborted) throw new AppError("aborted", "Stream was cancelled", { cause: err });
    throw new AppError("engine_error", "Stream from the engine broke off", { cause: err });
  } finally {
    clearTimeout(idleTimer);
    signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

/** Yields the `data:` payloads of a server-sent-event stream. */
export async function* readSseData(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  for await (const line of readLines(body, signal)) {
    if (line.startsWith("data:")) yield line.slice(5).trimStart();
  }
}

export function parseJsonLine(line: string, source: string): unknown {
  try {
    return JSON.parse(line);
  } catch (err) {
    throw new AppError("engine_error", `${source} sent malformed JSON`, { cause: err });
  }
}
