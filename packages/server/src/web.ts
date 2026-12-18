import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { AppError } from "@co/core";

/**
 * Outbound HTTP for web research (ADR-0014). Every connection's address is checked at connect time, through the
 * socket's own DNS lookup, so a hostname can't point at this machine, the LAN or a cloud metadata service, not on
 * the first request, not after a redirect and not by changing its DNS answer between check and connect.
 */

const MAX_REDIRECTS = 4;
const DEFAULT_TIMEOUT_MS = 20_000;
const KEY_HEADERS: ReadonlySet<string> = new Set(["authorization", "x-subscription-token"]);
export const USER_AGENT = "ClockworkOrchestrator/0.2 (local research assistant)";

/** True for addresses research must never reach: loopback, private, link-local, CGNAT, multicast, unspecified. */
export function isBlockedAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number, number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (v === 6) {
    const x = address.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isBlockedAddress(mapped[1]!);
    return x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8");
  }
  return true;
}

/** A DNS lookup that refuses blocked addresses; used as the socket's own lookup, so it guards the real connection. */
function guardedLookup(allowLoopback: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, "", 4);
      const list = addresses as LookupAddress[];
      const ok = list.filter((a) => !isBlockedAddress(a.address) || (allowLoopback && (a.address === "127.0.0.1" || a.address === "::1")));
      if (ok.length === 0) {
        return callback(Object.assign(new Error(`${hostname} resolves to a private or local address, which research may not reach.`), { code: "EBLOCKED" }), "", 4);
      }
      // The callback accepts either form: the full list when the caller asked for all addresses, else the first.
      if (options.all) return callback(null, ok);
      callback(null, ok[0]!.address, ok[0]!.family);
    });
  };
}

export interface SafeResponse {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly body: Buffer;
  /** The body was cut at the size cap. */
  readonly truncated: boolean;
}

export interface SafeGetOptions {
  readonly signal?: AbortSignal;
  readonly headers?: Readonly<Record<string, string>>;
  readonly maxBytes?: number;
  readonly timeoutMs?: number;
  /** Tests only: lets fake servers on 127.0.0.1 answer. Private ranges stay blocked. */
  readonly allowLoopback?: boolean;
}

function once(url: URL, opts: SafeGetOptions, signal: AbortSignal, maxBytes: number): Promise<{ res: IncomingMessage; body: Buffer; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && isBlockedAddress(literal) && !(opts.allowLoopback && (literal === "127.0.0.1" || literal === "::1"))) {
      return reject(new AppError("forbidden", `${url.hostname} is a private or local address, which research may not reach.`));
    }
    const requester = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = requester(
      url,
      {
        method: "GET",
        signal,
        lookup: guardedLookup(opts.allowLoopback ?? false),
        headers: { "user-agent": USER_AGENT, "accept-encoding": "identity", ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (c: Buffer) => {
          if (truncated) return;
          if (size + c.length > maxBytes) {
            chunks.push(c.subarray(0, maxBytes - size));
            truncated = true;
            res.destroy();
            resolve({ res, body: Buffer.concat(chunks), truncated });
            return;
          }
          size += c.length;
          chunks.push(c);
        });
        res.on("end", () => resolve({ res, body: Buffer.concat(chunks), truncated }));
        res.on("error", (err) => (truncated ? undefined : reject(err)));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** GET with connect-time address checks, manual redirects (each hop re-checked), a size cap and a deadline. */
export async function safeGet(rawUrl: string, opts: SafeGetOptions = {}): Promise<SafeResponse> {
  const signal = AbortSignal.any([opts.signal ?? new AbortController().signal, AbortSignal.timeout(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)]);
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AppError("validation_failed", "That isn't a valid web address.");
  }
  for (let hop = 0; ; hop++) {
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new AppError("validation_failed", "Only http and https addresses can be read.");
    if (url.username || url.password) throw new AppError("validation_failed", "Addresses with a user name or password aren't allowed.");
    let got: { res: IncomingMessage; body: Buffer; truncated: boolean };
    try {
      got = await once(url, opts, signal, opts.maxBytes ?? 3 * 1024 * 1024);
    } catch (err) {
      if (err instanceof AppError) throw err;
      if ((err as NodeJS.ErrnoException).code === "EBLOCKED") throw new AppError("forbidden", (err as Error).message);
      if (signal.aborted && !opts.signal?.aborted) throw new AppError("timeout", `${url.hostname} didn't answer in time.`);
      if (opts.signal?.aborted) throw err;
      throw new AppError("engine_unreachable", `Couldn't reach ${url.hostname}: ${(err as Error).message}`);
    }
    const status = got.res.statusCode ?? 0;
    const location = status >= 300 && status < 400 ? got.res.headers.location : undefined;
    if (location) {
      if (hop >= MAX_REDIRECTS) throw new AppError("engine_error", `Too many redirects from ${new URL(rawUrl).hostname}.`);
      const next = new URL(location, url);
      // An API key is for the site it was sent to, not for wherever that site redirects.
      if (next.origin !== url.origin && opts.headers) {
        opts = { ...opts, headers: Object.fromEntries(Object.entries(opts.headers).filter(([k]) => !KEY_HEADERS.has(k.toLowerCase()))) };
      }
      url = next;
      continue;
    }
    return { url: url.toString(), status, contentType: String(got.res.headers["content-type"] ?? ""), body: got.body, truncated: got.truncated };
  }
}
