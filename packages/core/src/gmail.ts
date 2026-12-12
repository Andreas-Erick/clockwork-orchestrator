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

export const GmailStatus = z.strictObject({
  /** disconnected: nothing saved. pending: waiting for the browser sign-in. expired: Google rejected the saved sign-in. */
  state: z.enum(["disconnected", "pending", "connected", "expired"]),
  email: z.string().nullable(),
  /** Why the last sign-in attempt or refresh failed, in plain words. */
  error: z.string().nullable(),
});
export type GmailStatus = z.infer<typeof GmailStatus>;

export const GmailConnectStarted = z.strictObject({ authUrl: z.url() });
export type GmailConnectStarted = z.infer<typeof GmailConnectStarted>;

/** Gmail message and thread ids are URL-safe base64-ish tokens; anything else never reaches a request path. */
export const GmailMessageId = z.string().regex(/^[A-Za-z0-9_-]{6,64}$/, "Use a message id from gmail_search.");

/** Label names the models may never add: deleting, spam-marking and touching sent mail are outside the connector's scope. */
export const GMAIL_FORBIDDEN_LABELS: ReadonlySet<string> = new Set(["TRASH", "SPAM", "SENT", "DRAFT", "CHAT"]);
