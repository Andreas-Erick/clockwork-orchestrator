import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { z } from "zod";
import { AppError, HTTP_STATUS_BY_CODE } from "@co/core";
import type { ServerConfig } from "./config.ts";
import type { Logger } from "./log.ts";

export const MAX_BODY_BYTES = 1_000_000;
/**
 * Sending a chat message may carry an attachment of up to 800,000 characters (SendMessageBody). Counted in bytes that
 * is up to 4 bytes per character in UTF-8, plus JSON escaping, so this one route reads up to 5 MB (code-breaker CB-A1).
 */
export const MAX_MESSAGE_BODY_BYTES = 5_000_000;
export const SESSION_COOKIE = "co_session";

export interface RequestContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: URL;
  readonly params: readonly string[];
  readonly correlationId: string;
  readonly log: Logger;
  /** Aborts when the client disconnects. */
  readonly signal: AbortSignal;
}

export type Handler = (ctx: RequestContext) => Promise<void>;
export interface Route {
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly pattern: RegExp;
  readonly handler: Handler;
  /** Routes reachable without a session (only when a token is configured). */
  readonly public?: boolean;
}

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
} as const;

const UI_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  // blob: lets GLTFLoader decode a .glb's embedded textures (office models and custom avatars).
  "img-src 'self' data: blob:",
  "connect-src 'self' blob:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join("; ");

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Constant-time token comparison. */
export function tokenMatches(expected: string, given: string | undefined): boolean {
  if (!given) return false;
  return timingSafeEqual(digest(expected), digest(given));
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

export function isAuthenticated(req: IncomingMessage, config: ServerConfig): boolean {
  if (!config.token) return true;
  const auth = req.headers.authorization;
  const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : undefined;
  return tokenMatches(config.token, bearer) || tokenMatches(config.token, readCookie(req, SESSION_COOKIE));
}

/**
 * DNS-rebinding and cross-site protection (research G11): on loopback the Host header must name
 * this server, and any Origin must be same-origin or explicitly allowed.
 */
export function checkOrigin(req: IncomingMessage, config: ServerConfig, boundPort: number): string | null {
  const host = req.headers.host ?? "";
  if (config.isLoopback) {
    const allowedHosts = [`127.0.0.1:${boundPort}`, `localhost:${boundPort}`, `[::1]:${boundPort}`];
    if (!allowedHosts.includes(host)) return `Host "${host}" is not allowed`;
  }
  const origin = req.headers.origin;
  if (origin) {
    if (origin === `http://${host}` || origin === `https://${host}`) return null;
    if (config.allowedOrigins.includes(origin)) return null;
    return `Origin "${origin}" is not allowed`;
  }
  // Browsers omit Origin on no-cors GETs (<img>, <script>, links), so use Fetch Metadata to refuse
  // requests another site starts ([SEC-04]). "none" (typed URL) and "same-origin" pass, and so do non-browser clients, which send no header.
  const site = req.headers["sec-fetch-site"];
  if (site === "cross-site" || site === "same-site") return `Cross-site request (${site}) is not allowed`;
  return null;
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(payload);
}

export function sendError(res: ServerResponse, err: AppError, correlationId: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  sendJson(res, HTTP_STATUS_BY_CODE[err.code], err.toEnvelope(correlationId));
}

export async function readJsonBody<S extends z.ZodType>(req: IncomingMessage, schema: S, maxBytes = MAX_BODY_BYTES): Promise<z.output<S>> {
  const type = req.headers["content-type"] ?? "";
  if (!type.startsWith("application/json")) {
    throw new AppError("validation_failed", "Send the request body as application/json.");
  }
  const tooLarge = () => new AppError("payload_too_large", `The request body is larger than ${maxBytes / 1_000_000} MB.`);
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new AppError("validation_failed", "The request body isn't valid JSON.");
  }
  return parseOrThrow(schema, raw);
}

/** A binary request body of one of `types`, at most `maxBytes` (checked while it streams, not only from the header). */
export async function readRawBody(req: IncomingMessage, opts: { types: readonly string[]; maxBytes: number }): Promise<Buffer> {
  const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (!opts.types.includes(type)) throw new AppError("validation_failed", `Send the file as ${opts.types.join(" or ")}.`);
  const tooLarge = () => new AppError("payload_too_large", `The file is larger than ${Math.round(opts.maxBytes / 1024 / 1024)} MB.`);
  if (Number(req.headers["content-length"] ?? 0) > opts.maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > opts.maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function parseOrThrow<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path.join(".") || "_";
    (fieldErrors[key] ??= []).push(issue.message);
  }
  throw new AppError("validation_failed", "Some fields are missing or invalid.", { fieldErrors });
}

/** Opens a server-sent-events response and returns a typed writer. */
export function openSse<T>(res: ServerResponse): { send: (event: T) => void; end: () => void } {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.flushHeaders();
  const heartbeat = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
  res.on("close", () => clearInterval(heartbeat));
  return {
    send: (event) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    end: () => {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    },
  };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".glb": "model/gltf-binary",
};

/** Serves the built web UI with a path-traversal check and SPA fallback. */
export async function serveStatic(webDir: string, url: URL, res: ServerResponse): Promise<boolean> {
  const root = path.resolve(webDir);
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  if (rel.includes("\0")) return false;
  let file = path.resolve(root, `.${rel}`);
  if (file !== root && !file.startsWith(root + path.sep)) return false;
  let info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    file = path.join(root, "index.html");
    info = await stat(file).catch(() => null);
    if (!info?.isFile()) return false;
  }
  const isHashedAsset = file.startsWith(path.join(root, "assets") + path.sep);
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
    "content-length": info.size,
    "cache-control": isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
    ...(file.endsWith(".html") ? { "content-security-policy": UI_CSP } : {}),
  });
  createReadStream(file).pipe(res);
  return true;
}

export function createRequestHandler(deps: {
  routes: readonly Route[];
  config: ServerConfig;
  log: Logger;
  boundPort: () => number;
}): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const correlationId = randomUUID();
    const started = Date.now();
    const log = deps.log.child({ correlationId });
    const abort = new AbortController();
    res.on("close", () => abort.abort());

    void (async () => {
      // Joined, not resolved: "//" and "//name/path" would otherwise be read as a host name.
      const target = req.url?.startsWith("/") ? `http://localhost${req.url}` : (req.url ?? "/");
      const url = URL.parse(target, "http://localhost");
      if (!url) return sendError(res, new AppError("validation_failed", "That address can't be read."), correlationId);
      try {
        const originProblem = checkOrigin(req, deps.config, deps.boundPort());
        if (originProblem) throw new AppError("forbidden", originProblem);

        if (!url.pathname.startsWith("/api/")) {
          if (req.method === "GET" && deps.config.webDir && (await serveStatic(deps.config.webDir, url, res))) return;
          throw new AppError("not_found", "Not found.");
        }

        for (const route of deps.routes) {
          if (route.method !== req.method) continue;
          const match = route.pattern.exec(url.pathname);
          if (!match) continue;
          if (!route.public && !isAuthenticated(req, deps.config)) throw new AppError("unauthenticated", "Sign in with the server token first.");
          await route.handler({ req, res, url, params: match.slice(1), correlationId, log, signal: abort.signal });
          return;
        }
        throw new AppError("not_found", `No route for ${req.method} ${url.pathname}.`);
      } catch (err) {
        const appErr = err instanceof AppError ? err : new AppError("internal", "Something went wrong on the server.", { cause: err });
        if (appErr.code === "internal") log.error("request_failed", { err, method: req.method, path: url.pathname });
        // Engine/timeout failures (5xx but expected to happen) are warnings; 4xx are the caller's problem, not ours.
        else if (HTTP_STATUS_BY_CODE[appErr.code] >= 500 && appErr.code !== "aborted") {
          log.warn("request_failed", { err, code: appErr.code, method: req.method, path: url.pathname });
        }
        sendError(res, appErr, correlationId);
      } finally {
        log.debug("request_handled", { method: req.method, path: url.pathname, status: res.statusCode, durationMs: Date.now() - started });
      }
    })();
  };
}

export { SECURITY_HEADERS };
