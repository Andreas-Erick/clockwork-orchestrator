import { z } from "zod";

/**
 * Gmail connector contracts (ADR-0009). The models may read, label and draft; nothing here can send or delete,
 * so text injected by an email can at worst propose a draft or a label change, and both stop at the Approval Gate.
 */

/** A Desktop-app OAuth client from Google Cloud (Credentials, Create OAuth client ID, Desktop app). */
export const ConnectGmailBody = z.strictObject({
  clientId: z
    .string()
    .trim()
    .regex(/^[\w-]+\.apps\.googleusercontent\.com$/, "That doesn't look like the key ID from Google: it ends in .apps.googleusercontent.com."),
  clientSecret: z.string().trim().min(8, "Paste the whole key password from Google.").max(200).regex(/^\S+$/, "The key password has no spaces."),
});
export type ConnectGmailBody = z.infer<typeof ConnectGmailBody>;

export const GmailAccountStatus = z.strictObject({
  email: z.string(),
  /** expired: Google rejected this account's saved sign-in; Reconnect signs it in again. */
  state: z.enum(["connected", "expired"]),
  /** Why this account's last refresh failed, in plain words. */
  error: z.string().nullable(),
});
export type GmailAccountStatus = z.infer<typeof GmailAccountStatus>;

/** Every connected mailbox (ADR-0019: several accounts, one Google key), and the browser sign-in in progress, if any. */
export const GmailStatus = z.strictObject({
  accounts: z.array(GmailAccountStatus),
  /** A browser sign-in is waiting for Google. */
  pending: z.boolean(),
  /** Why the last sign-in attempt failed, in plain words. */
  error: z.string().nullable(),
});
export type GmailStatus = z.infer<typeof GmailStatus>;

/** At least one mailbox is usable. */
export const gmailConnected = (s: GmailStatus): boolean => s.accounts.some((a) => a.state === "connected");

/** Signs in another account (or the same one again) with the saved key. `account` tells Google which one to offer. */
export const GmailSignInBody = z.strictObject({ account: z.email().optional() });
export type GmailSignInBody = z.infer<typeof GmailSignInBody>;

export const GmailConnectStarted = z.strictObject({ authUrl: z.url() });
export type GmailConnectStarted = z.infer<typeof GmailConnectStarted>;

/** Gmail message and thread ids are URL-safe base64-ish tokens; anything else never reaches a request path. */
export const GmailMessageId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, "Use a message id from gmail_search.");

/** Label names the models may never add: deleting, spam-marking and touching sent mail are outside the connector's scope. */
export const GMAIL_FORBIDDEN_LABELS: ReadonlySet<string> = new Set(["TRASH", "SPAM", "SENT", "DRAFT", "CHAT"]);
