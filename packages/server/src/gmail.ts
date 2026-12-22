import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { z } from "zod";
import { AppError, isAbortError, type ConnectGmailBody, type GmailStatus } from "@co/core";
import type { Logger } from "./log.ts";
import { htmlToText } from "./markup.ts";

export { htmlToText };
import { defaultSecretStore, type SecretStore } from "./secret-store.ts";

/**
 * Gmail connector (ADR-0009): Google OAuth for an installed app (loopback redirect + PKCE) and a small Gmail REST
 * client. gmail.modify is the narrowest scope that covers reading, labelling and creating drafts. It would also
 * allow sending, but no code path here sends or deletes mail.
 */
/** Google's access_denied covers both "you chose Cancel" and "this account isn't a test user of your key". */
export const ACCESS_DENIED_MESSAGE =
  "Google said access denied. Either the sign-in was cancelled, or the Gmail address you signed in with isn't a test user of your key: add it under Audience → Test users in Google Cloud, then connect again.";

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.modify";
export const CREDENTIALS_FILE = "gmail-oauth.json";
const CONNECT_WINDOW_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 20_000;
const FETCH_CONCURRENCY = 5;
const LABEL_CACHE_MS = 60_000;
/**
 * Email text past this is cut before any parsing: the model sees at most 6,000 characters anyway, and the cap keeps
 * a hostile multi-megabyte body from holding the event loop (SEC-01).
 */
export const MAX_EMAIL_TEXT_CHARS = 200_000;

export const EXPIRED_MESSAGE =
  "Google ended Clockwork's Gmail sign-in (it asks again every 7 days for your own key). Open Connections, Gmail, and choose Reconnect.";

export interface GmailEndpoints {
  readonly authorize: string;
  readonly token: string;
  readonly revoke: string;
  /** Origin of the Gmail REST API; requests go to {api}/gmail/v1/users/me/… */
  readonly api: string;
}

export const GOOGLE_ENDPOINTS: GmailEndpoints = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  revoke: "https://oauth2.googleapis.com/revoke",
  api: "https://gmail.googleapis.com",
};

/** One signed-in mailbox. Each keeps the key it signed in with, because a refresh token only works with its own key. */
const SavedAccount = z.strictObject({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  refreshToken: z.string().min(1),
  email: z.string(),
});
type SavedAccount = z.infer<typeof SavedAccount>;
const SavedKey = z.strictObject({ clientId: z.string().min(1), clientSecret: z.string().min(1) });
type SavedKey = z.infer<typeof SavedKey>;
/** Version 3: every account, and the key that new sign-ins use. Version 2 held one account, and loads as a list of one. */
const SavedCredentials = z.strictObject({ key: SavedKey, accounts: z.array(SavedAccount).min(1) });

const TokenResponse = z.object({ access_token: z.string().min(1), expires_in: z.number(), refresh_token: z.string().optional() });
const TokenError = z.object({ error: z.string(), error_description: z.string().optional() });
const GoogleApiError = z.object({ error: z.object({ message: z.string().optional() }) });

const Header = z.object({ name: z.string(), value: z.string() });
const Part = z.object({
  mimeType: z.string().optional(),
  filename: z.string().optional(),
  headers: z.array(Header).optional(),
  body: z.object({ data: z.string().optional(), size: z.number().optional() }).optional(),
  get parts() {
    return z.array(Part).optional();
  },
});
type Part = z.infer<typeof Part>;
const ApiMessage = z.object({
  id: z.string(),
  threadId: z.string(),
  labelIds: z.array(z.string()).optional(),
  snippet: z.string().optional(),
  internalDate: z.string().optional(),
  payload: Part.optional(),
});
type ApiMessage = z.infer<typeof ApiMessage>;
const MessageList = z.object({ messages: z.array(z.object({ id: z.string(), threadId: z.string() })).optional() });
const ApiLabel = z.object({ id: z.string(), name: z.string(), type: z.string().optional() });
const LabelList = z.object({ labels: z.array(ApiLabel).optional() });
const ApiThread = z.object({ messages: z.array(ApiMessage).optional() });
const Profile = z.object({ emailAddress: z.string() });
const Draft = z.object({ id: z.string() });

export interface GmailLabel {
  readonly id: string;
  readonly name: string;
}

export interface GmailSummary {
  readonly id: string;
  readonly threadId: string;
  /** UTC, "YYYY-MM-DD HH:MM". */
  readonly date: string;
  readonly from: string;
  readonly to: string;
  readonly cc: string;
  readonly subject: string;
  readonly snippet: string;
  readonly labels: readonly string[];
  /** The RFC 5322 Message-ID and References headers, used to thread a reply draft. */
  readonly messageIdHeader: string;
  readonly references: string;
}

export interface GmailMessage extends GmailSummary {
  readonly body: string;
  readonly attachments: readonly string[];
}

/** What the Gmail tools may do. There is deliberately no send, trash or delete. */
export interface GmailClient {
  readonly account: string;
  search(query: string, max: number, signal: AbortSignal): Promise<GmailSummary[]>;
  summaries(ids: readonly string[], signal: AbortSignal): Promise<GmailSummary[]>;
  read(id: string, signal: AbortSignal): Promise<GmailMessage>;
  /** The newest message in a conversation that came after `message` (the user's own replies count, drafts don't). */
  newerInThread(message: Pick<GmailSummary, "id" | "threadId">, signal: AbortSignal): Promise<GmailSummary | null>;
  labels(signal: AbortSignal): Promise<GmailLabel[]>;
  createLabel(name: string, signal: AbortSignal): Promise<GmailLabel>;
  modify(ids: readonly string[], addLabelIds: readonly string[], removeLabelIds: readonly string[], signal: AbortSignal): Promise<void>;
  createDraft(rawMime: string, threadId: string | null, signal: AbortSignal): Promise<string>;
}

/**
 * The mailboxes connected when this was taken, each client pinned to its sign-in: a tool call approved for one
 * account fails closed if that account is removed or signed in again before it runs (SEC-03).
 */
export interface GmailMailboxes {
  /** Connected accounts, in the order they were added. Never empty. */
  readonly accounts: readonly string[];
  /** The named account (any case), or the only one. Throws, naming the accounts, when several are connected and none is named. */
  pick(account?: string): GmailClient;
  readonly all: readonly GmailClient[];
}

export interface GmailService {
  status(): GmailStatus;
  /** At least one account is connected and not expired. */
  isConnected(): boolean;
  /** Throws when no account is connected. */
  mailboxes(): GmailMailboxes;
  /**
   * Starts a browser sign-in. With a body it uses that key; without one, the saved key (to add another account or
   * reconnect one). `hint` names the account Google should offer. The account that signs in is added, or replaced.
   */
  beginConnect(body?: ConnectGmailBody, hint?: string): Promise<{ authUrl: string }>;
  /** Stops waiting for a browser sign-in. Connected accounts stay. */
  cancelSignIn(): void;
  /** Forgets one account and asks Google to revoke its sign-in. With the last account the saved key goes too. */
  disconnect(account: string): Promise<void>;
  dispose(): void;
}

// ---------- message parsing (pure) ----------

const header = (headers: readonly { name: string; value: string }[] | undefined, name: string): string =>
  headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

const decodeBase64Url = (data: string): string => Buffer.from(data, "base64url").toString("utf8");

function findPart(part: Part, mimeType: string): Part | null {
  if (part.filename) return null; // an attachment, not the message text
  if (part.mimeType?.toLowerCase() === mimeType && part.body?.data) return part;
  for (const child of part.parts ?? []) {
    const hit = findPart(child, mimeType);
    if (hit) return hit;
  }
  return null;
}

function collectAttachments(part: Part, out: string[]): string[] {
  if (part.filename) out.push(`${part.filename} (${Math.max(1, Math.round((part.body?.size ?? 0) / 1024))} KB)`);
  for (const child of part.parts ?? []) collectAttachments(child, out);
  return out;
}

/** The message text: text/plain when present, otherwise the HTML part as text. */
export function messageText(payload: Part | undefined): string {
  if (!payload) return "";
  const plain = findPart(payload, "text/plain");
  const plainText = plain?.body?.data ? decodeBase64Url(plain.body.data).slice(0, MAX_EMAIL_TEXT_CHARS).trim() : "";
  if (plainText) return plainText; // some senders add a blank text part next to the real HTML one
  const html = findPart(payload, "text/html");
  if (html?.body?.data) return htmlToText(decodeBase64Url(html.body.data));
  return "";
}

function toSummary(m: ApiMessage, labelNames: ReadonlyMap<string, string>): GmailSummary {
  const h = m.payload?.headers;
  const ms = Number(m.internalDate);
  return {
    id: m.id,
    threadId: m.threadId,
    date: Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "",
    from: header(h, "From"),
    to: header(h, "To"),
    cc: header(h, "Cc"),
    subject: header(h, "Subject"),
    snippet: m.snippet ?? "",
    labels: (m.labelIds ?? []).map((id) => labelNames.get(id) ?? id),
    messageIdHeader: header(h, "Message-ID"),
    references: header(h, "References"),
  };
}

// ---------- draft MIME (pure) ----------

const stripLineBreaks = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

export interface DraftParts {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly body: string;
  /** Message-ID of the email being answered; joins the draft to its conversation. */
  readonly inReplyTo?: string | null;
  readonly references?: string | null;
}

/** An RFC 5322 plain-text message. Header values never carry line breaks, so nothing can add headers. */
export function buildDraftMime(d: DraftParts): string {
  const lines = [`To: ${d.to.map(stripLineBreaks).join(", ")}`];
  if (d.cc.length) lines.push(`Cc: ${d.cc.map(stripLineBreaks).join(", ")}`);
  lines.push(`Subject: ${encodeHeader(stripLineBreaks(d.subject))}`);
  if (d.inReplyTo) {
    const replyId = stripLineBreaks(d.inReplyTo);
    lines.push(`In-Reply-To: ${replyId}`, `References: ${`${stripLineBreaks(d.references ?? "")} ${replyId}`.trim()}`);
  }
  const body = Buffer.from(d.body.replace(/\r?\n/g, "\r\n"), "utf8").toString("base64");
  lines.push("MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", ...(body.match(/.{1,76}/g) ?? []));
  return lines.join("\r\n");
}

// ---------- service ----------

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function callbackPage(title: string, detail: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(title)}</title><body style="font:16px system-ui;margin:3rem;max-width:36rem"><h1 style="font-size:1.4rem">${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></body>`;
}

interface PendingConnect {
  readonly server: Server;
  readonly timer: NodeJS.Timeout;
  readonly state: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly key: SavedKey;
  handling: boolean;
}

/** A connected account's live state. Signing the account in again makes a new Conn, so clients pinned to the old one fail closed. */
interface Conn {
  readonly saved: SavedAccount;
  expired: boolean;
  error: string | null;
  access: { token: string; expiresAt: number } | null;
  refreshing: Promise<string> | null;
  labelCache: { at: number; labels: GmailLabel[] } | null;
}

/** On disk the credentials are one sealed blob; nothing in the file is readable without the keystore. */
const CredentialsFile = z.strictObject({ version: z.union([z.literal(2), z.literal(3)]), store: z.enum(["dpapi", "plain"]), sealed: z.string().min(1) });

/** A log-safe reason: an error code or class name, never a message (a JSON.parse message quotes its input). */
const reasonOf = (err: unknown) => (err as NodeJS.ErrnoException | null)?.code ?? (err instanceof Error ? err.name : "unknown");

const accountKey = (email: string) => email.trim().toLowerCase();

export async function createGmailService(opts: {
  dataDir: string;
  log: Logger;
  endpoints?: Partial<GmailEndpoints>;
  /** Encrypts the saved sign-in; DPAPI on Windows by default. */
  secrets?: SecretStore;
}): Promise<GmailService> {
  const endpoints: GmailEndpoints = { ...GOOGLE_ENDPOINTS, ...opts.endpoints };
  const log = opts.log;
  const secrets = opts.secrets ?? defaultSecretStore();
  const file = opts.dataDir === ":memory:" ? null : path.join(opts.dataDir, CREDENTIALS_FILE);

  /** Keyed by lower-cased address, in the order the accounts were added. */
  const conns = new Map<string, Conn>();
  let key: SavedKey | null = null;
  let lastError: string | null = null;
  let pending: PendingConnect | null = null;
  /** Saves and removals run one at a time, so a file write never races another change to the account list. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };

  if (secrets.kind === "plain") log.warn("gmail_secrets_unsealed", { reason: "no_os_keystore" });

  const newConn = (saved: SavedAccount): Conn => ({ saved, expired: false, error: null, access: null, refreshing: null, labelCache: null });

  async function load(): Promise<void> {
    if (!file) return;
    let raw: string;
    try {
      raw = await readFile(file, "utf8");
    } catch (err) {
      if (reasonOf(err) !== "ENOENT") log.warn("gmail_credentials_unreadable", { reason: reasonOf(err) });
      return;
    }
    try {
      const stored = CredentialsFile.parse(JSON.parse(raw));
      if (stored.store === "dpapi" && secrets.kind !== "dpapi") throw new Error("keystore_mismatch");
      const plain: unknown = JSON.parse(stored.store === "dpapi" ? await secrets.open(stored.sealed) : stored.sealed);
      const creds =
        stored.version === 2
          ? ((one) => ({ key: { clientId: one.clientId, clientSecret: one.clientSecret }, accounts: [one] }))(SavedAccount.parse(plain))
          : SavedCredentials.parse(plain);
      key = creds.key;
      for (const a of creds.accounts) conns.set(accountKey(a.email), newConn(a));
    } catch (err) {
      lastError = "The saved Gmail sign-in couldn't be opened on this Windows account. Connect again.";
      log.warn("gmail_credentials_unreadable", { reason: reasonOf(err) });
    }
  }

  /** Writes this account list (and key) to disk; an empty list removes the file. */
  async function persist(accounts: readonly SavedAccount[], withKey: SavedKey | null): Promise<void> {
    if (!file) return;
    if (accounts.length === 0 || !withKey) return rm(file, { force: true });
    const plain = JSON.stringify({ key: withKey, accounts: [...accounts] } satisfies z.input<typeof SavedCredentials>);
    const stored = { version: 3, store: secrets.kind, sealed: await secrets.seal(plain) };
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    await writeFile(tmp, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600 });
    try {
      await rename(tmp, file);
    } catch (err) {
      await rm(tmp, { force: true }); // never leave a second copy behind (SEC-06)
      throw err;
    }
  }

  const savedAccounts = () => [...conns.values()].map((c) => c.saved);
  const isLive = (conn: Conn) => conns.get(accountKey(conn.saved.email)) === conn;

  const changed = () =>
    new AppError("conflict", "That Gmail account's connection changed after this was started (it was removed or signed in again). Run the step again.");

  const withTimeout = (signal?: AbortSignal) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS));

  async function send(url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
    try {
      return await fetch(url, { ...init, signal: withTimeout(signal) });
    } catch (err) {
      if (signal?.aborted) throw err;
      if (isAbortError(err) || (err instanceof Error && err.name === "TimeoutError")) throw new AppError("timeout", "Google didn't answer within 20 s.", { cause: err });
      throw new AppError("engine_unreachable", "Couldn't reach Google. Check your internet connection, then try again.", { cause: err });
    }
  }

  const postForm = (url: string, fields: Record<string, string>, signal?: AbortSignal) =>
    send(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() }, signal);

  async function tokenFailure(res: Response): Promise<{ code: string; message: string }> {
    const parsed = TokenError.safeParse(await res.json().catch(() => null));
    const code = parsed.success ? parsed.data.error : `http_${res.status}`;
    const detail = parsed.success ? (parsed.data.error_description ?? parsed.data.error) : `HTTP ${res.status}`;
    return { code, message: detail.slice(0, 300) };
  }

  const expiredError = (email: string) => new AppError("forbidden", conns.size > 1 ? `${email}: ${EXPIRED_MESSAGE}` : EXPIRED_MESSAGE);

  async function refreshAccess(conn: Conn): Promise<string> {
    const c = conn.saved;
    const res = await postForm(endpoints.token, { client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refreshToken, grant_type: "refresh_token" });
    // The account may have been removed or signed in again while Google answered: this result belongs to the old sign-in.
    if (!isLive(conn)) throw changed();
    if (!res.ok) {
      const failure = await tokenFailure(res);
      if (!isLive(conn)) throw changed();
      if (failure.code === "invalid_grant" || failure.code === "invalid_client" || failure.code === "unauthorized_client") {
        conn.expired = true;
        conn.error = EXPIRED_MESSAGE;
        conn.access = null;
        log.warn("gmail_signin_expired", { reason: failure.code });
        throw expiredError(c.email);
      }
      throw new AppError("engine_error", `Google refused to refresh the Gmail sign-in: ${failure.message}`);
    }
    const parsed = TokenResponse.safeParse(await res.json().catch(() => null));
    if (!isLive(conn)) throw changed();
    if (!parsed.success) throw new AppError("engine_error", "Google sent a sign-in reply Clockwork couldn't read.");
    conn.access = { token: parsed.data.access_token, expiresAt: Date.now() + parsed.data.expires_in * 1000 };
    return conn.access.token;
  }

  function accessToken(conn: Conn): Promise<string> {
    if (!isLive(conn)) return Promise.reject(changed());
    if (conn.access && conn.access.expiresAt > Date.now() + 60_000) return Promise.resolve(conn.access.token);
    if (!conn.refreshing) {
      const p: Promise<string> = refreshAccess(conn).finally(() => {
        if (conn.refreshing === p) conn.refreshing = null;
      });
      conn.refreshing = p;
    }
    return conn.refreshing;
  }

  const notConnected = () => {
    const anyExpired = [...conns.values()].some((c) => c.expired);
    return new AppError("forbidden", anyExpired ? EXPIRED_MESSAGE : "Gmail isn't connected. Open Connections, Gmail, to connect it.");
  };

  async function apiFailure(res: Response): Promise<AppError> {
    const parsed = GoogleApiError.safeParse(await res.json().catch(() => null));
    const detail = (parsed.success ? parsed.data.error.message : undefined)?.slice(0, 300) ?? `HTTP ${res.status}`;
    if (res.status === 404) return new AppError("not_found", "Gmail has no email or label with that id in this account. Use an id (and its account) from gmail_search.");
    if (res.status === 429) return new AppError("engine_error", "Gmail is limiting requests right now. Try again in a minute.");
    if (res.status === 403) return new AppError("forbidden", `Gmail refused: ${detail}`);
    if (res.status === 400) return new AppError("validation_failed", `Gmail rejected the request: ${detail}`);
    return new AppError("engine_error", `Gmail had a problem (code ${res.status}). Try again in a minute; if it keeps happening, remove the Gmail account and connect it again.`);
  }

  /** One Gmail REST call for this sign-in, retried once with a fresh access token when the old one was rejected. */
  async function call(conn: Conn, method: "GET" | "POST", pathname: string, body: unknown, signal: AbortSignal): Promise<Response> {
    if (!isLive(conn)) throw changed();
    if (conn.expired) throw expiredError(conn.saved.email);
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken(conn);
      const res = await send(
        `${endpoints.api}/gmail/v1/users/me/${pathname}`,
        {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        signal,
      );
      if (!isLive(conn)) throw changed();
      if (res.status === 401 && attempt === 0) {
        conn.access = null;
        continue;
      }
      if (!res.ok) throw await apiFailure(res);
      return res;
    }
  }

  async function json<S extends z.ZodType>(conn: Conn, schema: S, method: "GET" | "POST", pathname: string, body: unknown, signal: AbortSignal): Promise<z.output<S>> {
    const res = await call(conn, method, pathname, body, signal);
    const parsed = schema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new AppError("engine_error", "Gmail sent a reply Clockwork couldn't read.");
    return parsed.data;
  }

  const METADATA = ["From", "To", "Cc", "Subject", "Message-ID", "References"].map((h) => `metadataHeaders=${encodeURIComponent(h)}`).join("&");
  const id = (raw: string) => encodeURIComponent(raw);

  /** A client pinned to one sign-in: if the account is removed or signed in again, its calls fail closed. */
  function clientFor(conn: Conn): GmailClient {
    async function labels(signal: AbortSignal): Promise<GmailLabel[]> {
      if (conn.labelCache && Date.now() - conn.labelCache.at < LABEL_CACHE_MS) return conn.labelCache.labels;
      const res = await json(conn, LabelList, "GET", "labels", undefined, signal);
      const list = (res.labels ?? []).map((l) => ({ id: l.id, name: l.name }));
      conn.labelCache = { at: Date.now(), labels: list };
      return list;
    }
    const labelNames = async (signal: AbortSignal) => new Map((await labels(signal)).map((l) => [l.id, l.name]));
    async function summaries(ids: readonly string[], signal: AbortSignal): Promise<GmailSummary[]> {
      const names = await labelNames(signal);
      const messages = await mapLimit(ids, FETCH_CONCURRENCY, (m) => json(conn, ApiMessage, "GET", `messages/${id(m)}?format=metadata&${METADATA}`, undefined, signal));
      return messages.map((m) => toSummary(m, names));
    }
    return {
      account: conn.saved.email,
      async search(query, max, signal) {
        const list = await json(conn, MessageList, "GET", `messages?q=${encodeURIComponent(query)}&maxResults=${max}`, undefined, signal);
        return summaries((list.messages ?? []).map((m) => m.id), signal);
      },
      summaries,
      async read(messageId, signal) {
        const [m, names] = await Promise.all([json(conn, ApiMessage, "GET", `messages/${id(messageId)}?format=full`, undefined, signal), labelNames(signal)]);
        return { ...toSummary(m, names), body: messageText(m.payload), attachments: m.payload ? collectAttachments(m.payload, []) : [] };
      },
      async newerInThread(message, signal) {
        const thread = await json(conn, ApiThread, "GET", `threads/${id(message.threadId)}?format=metadata&${METADATA}`, undefined, signal);
        const at = (m: ApiMessage) => Number(m.internalDate ?? 0);
        const real = (thread.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT")).sort((a, b) => at(b) - at(a));
        const answered = real.find((m) => m.id === message.id);
        const newest = real[0];
        if (!answered || !newest || at(newest) <= at(answered)) return null;
        return toSummary(newest, await labelNames(signal));
      },
      labels,
      async createLabel(name, signal) {
        const created = await json(conn, ApiLabel, "POST", "labels", { name, labelListVisibility: "labelShow", messageListVisibility: "show" }, signal);
        conn.labelCache = null;
        return { id: created.id, name: created.name };
      },
      async modify(ids, addLabelIds, removeLabelIds, signal) {
        await call(conn, "POST", "messages/batchModify", { ids, addLabelIds, removeLabelIds }, signal);
      },
      async createDraft(rawMime, threadId, signal) {
        const message = { raw: Buffer.from(rawMime, "utf8").toString("base64url"), ...(threadId ? { threadId } : {}) };
        return (await json(conn, Draft, "POST", "drafts", { message }, signal)).id;
      },
    };
  }

  function mailboxes(): GmailMailboxes {
    const live = [...conns.values()].filter((c) => !c.expired);
    if (live.length === 0) throw notConnected();
    const clients = live.map(clientFor);
    const accounts = clients.map((c) => c.account);
    return {
      accounts,
      all: clients,
      pick(account) {
        if (account === undefined) {
          if (clients.length === 1) return clients[0]!;
          throw new AppError("validation_failed", `Several Gmail accounts are connected (${accounts.join(", ")}). Set account to the one this is about.`);
        }
        const hit = clients.find((c) => accountKey(c.account) === accountKey(account));
        if (hit) return hit;
        if (conns.get(accountKey(account))?.expired) throw expiredError(account);
        throw new AppError("validation_failed", `No connected Gmail account is ${account}. Connected: ${accounts.join(", ")}.`);
      },
    };
  }

  function closeServer(server: Server): void {
    server.close();
    server.closeIdleConnections();
  }

  function closePending(): void {
    const p = pending;
    if (!p) return;
    pending = null;
    clearTimeout(p.timer);
    closeServer(p.server);
  }

  async function completeSignIn(p: PendingConnect, code: string): Promise<string> {
    // The user can cancel (or start another sign-in) while Google answers; that must win.
    const cancelled = () => new AppError("conflict", "The Gmail sign-in was cancelled in Clockwork before it finished.");
    const res = await postForm(endpoints.token, {
      code,
      client_id: p.key.clientId,
      client_secret: p.key.clientSecret,
      redirect_uri: p.redirectUri,
      grant_type: "authorization_code",
      code_verifier: p.verifier,
    });
    if (!res.ok) throw new AppError("forbidden", `Google refused the sign-in: ${(await tokenFailure(res)).message}`);
    const tokens = TokenResponse.safeParse(await res.json().catch(() => null));
    if (!tokens.success) throw new AppError("engine_error", "Google sent a sign-in reply Clockwork couldn't read.");
    if (!tokens.data.refresh_token) {
      throw new AppError("engine_error", "Google didn't grant a lasting sign-in. Remove Clockwork at myaccount.google.com/permissions, then connect again.");
    }
    const refreshToken = tokens.data.refresh_token;
    const profileRes = await send(`${endpoints.api}/gmail/v1/users/me/profile`, { headers: { authorization: `Bearer ${tokens.data.access_token}` } });
    if (!profileRes.ok) throw await apiFailure(profileRes);
    const profile = Profile.safeParse(await profileRes.json().catch(() => null));
    if (!profile.success) throw new AppError("engine_error", "Gmail sent a reply Clockwork couldn't read.");
    const email = profile.data.emailAddress;
    const saved: SavedAccount = { clientId: p.key.clientId, clientSecret: p.key.clientSecret, refreshToken, email };

    return serial(async () => {
      if (pending !== p) throw cancelled();
      const k = accountKey(email);
      // The same account signing in again keeps its place in the list; a new one goes last.
      const next = conns.has(k) ? savedAccounts().map((a) => (accountKey(a.email) === k ? saved : a)) : [...savedAccounts(), saved];
      await persist(next, p.key);
      if (pending !== p) {
        // Cancelled while the file was being written: put the old list back on disk.
        await persist(savedAccounts(), key);
        throw cancelled();
      }
      const conn = newConn(saved);
      conn.access = { token: tokens.data.access_token, expiresAt: Date.now() + tokens.data.expires_in * 1000 };
      conns.set(k, conn); // replaces (and so retires) an older sign-in of this account
      key = p.key;
      lastError = null;
      log.info("gmail_connected", { accounts: conns.size });
      return email;
    });
  }

  async function onCallback(p: PendingConnect, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, title: string, detail: string, then?: () => void) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" });
      res.end(callbackPage(title, detail));
      // Also when the tab was closed before the answer was ready; the page itself is only a courtesy then.
      if (then) res.destroyed ? then() : res.once("close", then);
    };
    const finish = () => {
      if (pending === p) closePending();
    };
    const url = new URL(req.url ?? "/", p.redirectUri);
    if (req.method !== "GET" || url.pathname !== "/") return reply(404, "Not found", "");
    // A request without the state this sign-in created didn't come from Google's redirect for it: ignore it.
    if (url.searchParams.get("state") !== p.state || p.handling) return reply(400, "This sign-in link doesn't match", "Start again from Clockwork.");
    p.handling = true;
    const code = url.searchParams.get("code");
    if (!code) {
      const googleError = url.searchParams.get("error");
      lastError = googleError === "access_denied" ? ACCESS_DENIED_MESSAGE : "Google didn't finish the sign-in.";
      log.warn("gmail_connect_failed", { reason: googleError ?? "no_code" });
      return reply(200, "Gmail wasn't connected", lastError, finish);
    }
    try {
      const email = await completeSignIn(p, code);
      reply(200, "Gmail connected", `Clockwork can now work in ${email}. You can close this tab.`, finish);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      log.warn("gmail_connect_failed", { reason: reasonOf(err) });
      reply(200, "Gmail wasn't connected", lastError, finish);
    }
  }

  await load();

  return {
    status() {
      return {
        accounts: [...conns.values()].map((c) => ({ email: c.saved.email, state: c.expired ? "expired" : "connected", error: c.error })),
        pending: pending !== null,
        error: lastError,
      };
    },
    isConnected: () => [...conns.values()].some((c) => !c.expired),
    mailboxes,
    async beginConnect(body, hint) {
      const useKey: SavedKey | null = body ? { clientId: body.clientId, clientSecret: body.clientSecret } : key;
      if (!useKey) throw new AppError("validation_failed", "Paste the key ID and key password from Google first.");
      const state = randomBytes(16).toString("base64url");
      const verifier = randomBytes(48).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      let current: PendingConnect | null = null;
      const server = createServer((req, res) => {
        if (current && pending === current) void onCallback(current, req, res);
        else (res.writeHead(410), res.end());
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
      });
      server.unref();
      // Replace any earlier sign-in only now, after the await, so two overlapping requests can't orphan a listener (SEC-08).
      closePending();
      lastError = null;
      const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const timer = setTimeout(() => {
        closeServer(server);
        if (pending !== current) return;
        lastError = "The Google sign-in wasn't finished within 5 minutes. Choose Connect to try again.";
        closePending();
      }, CONNECT_WINDOW_MS);
      timer.unref();
      current = { server, timer, state, verifier, redirectUri, key: useKey, handling: false };
      pending = current;
      const url = new URL(endpoints.authorize);
      url.search = new URLSearchParams({
        client_id: useKey.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: GMAIL_SCOPE,
        access_type: "offline",
        // select_account: the browser may already be signed in to another Google account; let the user pick.
        prompt: "consent select_account",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        ...(hint ? { login_hint: hint } : {}),
      }).toString();
      return { authUrl: url.toString() };
    },
    cancelSignIn() {
      closePending();
      lastError = null;
    },
    disconnect(account) {
      return serial(async () => {
        const k = accountKey(account);
        const old = conns.get(k);
        if (!old) throw new AppError("not_found", `No Gmail account ${account} is connected.`);
        const rest = savedAccounts().filter((a) => accountKey(a.email) !== k);
        await persist(rest, rest.length ? key : null);
        conns.delete(k); // retires every client pinned to it
        if (conns.size === 0) key = null;
        // Best effort: tell Google to drop the grant too. Locally it is gone either way.
        await postForm(endpoints.revoke, { token: old.saved.refreshToken }).catch((err: unknown) => log.warn("gmail_revoke_failed", { reason: reasonOf(err) }));
        log.info("gmail_disconnected", { accounts: conns.size });
      });
    },
    dispose: closePending,
  };
}
