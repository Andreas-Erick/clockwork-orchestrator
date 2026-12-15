import { useEffect, useState, type FormEvent } from "react";
import type { GmailStatus } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useArmed } from "../lib/hooks.ts";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

const POLL_MS = 2_000;
const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** Google's own setup pages for a personal Gmail key (Google Auth Platform). */
const GOOGLE_STEPS = [
  { href: "https://console.cloud.google.com/apis/library/gmail.googleapis.com", label: "Turn on Gmail access", detail: "Sign in to Google, create a project if asked, then choose Enable." },
  { href: "https://console.cloud.google.com/auth/audience", label: "Add yourself as a tester", detail: "If Google asks, choose Get started and fill in an app name and your email, with the audience External. Then under Test users choose Add users and add the exact Gmail address you'll connect. Without this, Google shows Error 403: access_denied." },
  { href: "https://console.cloud.google.com/auth/clients/create", label: "Create your key", detail: "Pick the type Desktop app, then copy its two values (the ID ends in apps.googleusercontent.com) into the boxes below." },
] as const;

/** Connects Gmail mailboxes, one or several (ADR-0009, ADR-0019): read and search freely, labels and drafts behind approval. */
export function GmailSection({
  open,
  onError,
  defaultOpen,
  onTryInbox,
}: {
  readonly open: boolean;
  readonly onError: (message: string | null) => void;
  /** Expanded when the sheet was opened to connect Gmail. */
  readonly defaultOpen?: boolean;
  /** "Try it": closes the sheet and starts an inbox task. */
  readonly onTryInbox?: () => void;
}) {
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { armed, arm, disarm, confirmable } = useArmed();
  const [loadFailed, setLoadFailed] = useState(false);

  const load = () => {
    setLoadFailed(false);
    void api
      .gmailStatus()
      .then(setStatus)
      .catch(() => setLoadFailed(true));
  };
  useEffect(() => {
    if (open) load();
  }, [open]);

  // While the browser sign-in is open, the server is the one that hears back from Google: watch it for the result.
  const waiting = open && status?.pending === true;
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      void api
        .gmailStatus()
        .then(setStatus)
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [waiting]);

  const startSignIn = async (begin: () => Promise<{ authUrl: string }>): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    onError(null);
    try {
      const res = await begin();
      setAuthUrl(res.authUrl);
      setStatus((s) => (s ? { ...s, pending: true, error: null } : s));
      window.open(res.authUrl, "_blank", "noopener,noreferrer");
      return true;
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't start the Google sign-in.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const connect = (e: FormEvent) => {
    e.preventDefault();
    void startSignIn(() => api.connectGmail({ clientId: clientId.trim(), clientSecret: clientSecret.trim() })).then((started) => {
      if (started) setClientSecret("");
    });
  };

  // Leaves a sign-in that is waiting for Google (a mistyped key would otherwise wait out the server's 5 minutes).
  const cancelSignIn = async () => {
    try {
      await api.cancelGmailSignIn();
      setStatus((s) => (s ? { ...s, pending: false, error: null } : s));
      setAuthUrl(null);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't cancel the sign-in.");
    }
  };

  const remove = async (email: string) => {
    const key = `remove:${email}`;
    if (!confirmable(key)) return arm(key);
    disarm();
    try {
      await api.removeGmailAccount(email);
      setStatus((s) => (s ? { ...s, accounts: s.accounts.filter((a) => a.email !== email) } : s));
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't remove that Gmail account.");
    }
  };

  const accounts = status?.accounts ?? [];
  const pending = status?.pending === true;
  const expiredCount = accounts.filter((a) => a.state === "expired").length;
  const summary =
    status === null
      ? loadFailed
        ? "couldn't check"
        : "checking…"
      : accounts.length === 0
        ? pending
          ? "waiting for sign-in"
          : "not connected"
        : accounts.length === 1
          ? expiredCount
            ? "sign in again"
            : `connected as ${accounts[0]!.email}`
          : `${accounts.length} accounts${expiredCount ? ` · ${expiredCount} to sign in again` : ""}`;
  const last = accounts.length === 1;

  return (
    <details className="receipt receipt--section" open={defaultOpen || undefined}>
      <summary>
        <span>Gmail · {summary}</span>
        <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>
          {status !== null && accounts.length === 0 && !pending ? "Let the AI sort your inbox and draft replies · one-time setup, about 10 minutes" : "Let the AI sort your inbox and draft replies"}
        </span>
      </summary>
      <div className="receipt__body">
        <p style={hint}>
          The AI can search and read your mail. Adding labels, archiving and saving reply drafts each wait for your OK. Clockwork never sends or deletes
          email: you send drafts yourself from Gmail.
        </p>

        {status === null ? (
          loadFailed ? (
            <p style={hint}>
              Couldn't check whether Gmail is connected.{" "}
              <button type="button" className="btn btn--quiet" onClick={load}>
                Try again
              </button>
            </p>
          ) : (
            <p style={hint} role="status">
              Checking Gmail…
            </p>
          )
        ) : null}

        {status?.error ? (
          <div className="notice" role="status">
            <p>{status.error}</p>
          </div>
        ) : null}

        {accounts.length > 0 ? (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }} aria-label="Connected Gmail accounts">
            {accounts.map((a) => {
              const removeArmed = armed === `remove:${a.email}`;
              return (
                <li key={a.email} style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
                  {a.state === "connected" ? <span className="pill pill--ok">Connected</span> : <span className="pill pill--warn">Sign in again</span>}
                  <span style={{ overflowWrap: "anywhere" }}>{a.email}</span>
                  {a.state === "expired" ? (
                    <button type="button" className="btn btn--primary" disabled={busy || pending} onClick={() => void startSignIn(() => api.reconnectGmail(a.email))}>
                      {busy ? "Opening…" : "Reconnect"}
                    </button>
                  ) : null}
                  <span style={{ marginInlineStart: "auto" }}>
                    <button
                      type="button"
                      className={removeArmed ? "btn btn--danger" : "btn btn--quiet"}
                      onClick={() => void remove(a.email)}
                      aria-label={removeArmed ? `Confirm removing ${a.email}` : `Remove ${a.email}`}
                      title={
                        last
                          ? "Clockwork forgets this Gmail sign-in and your key. To connect again you'll paste your key again."
                          : "Clockwork forgets this account's sign-in. Your other accounts stay connected."
                      }
                    >
                      <TwoStepLabel armed={removeArmed} idle="Remove" confirm="Confirm remove" />
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}

        {accounts.length > 0 && !pending ? (
          <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn--quiet"
              disabled={busy}
              onClick={() => void startSignIn(() => api.reconnectGmail())}
              title="Signs in another Gmail address with the same key. Google lets you pick the account."
            >
              {busy ? "Opening…" : "Add another account"}
            </button>
            {onTryInbox && accounts.length > expiredCount ? (
              <button type="button" className="btn btn--primary" onClick={onTryInbox} title="Starts a task that goes through your unread mail. You approve the plan and every change.">
                Try it: sort my unread mail
              </button>
            ) : null}
            <p style={{ ...hint, flex: "1 1 100%" }}>
              Before adding another address, add it under{" "}
              <a href={GOOGLE_STEPS[1].href} target="_blank" rel="noopener noreferrer">
                Test users ↗
              </a>{" "}
              in Google Cloud, or Google says access denied. With several accounts, the AI searches all of them unless you name one.
            </p>
          </div>
        ) : null}

        {pending ? (
          <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
            <p role="status" style={{ margin: 0, flex: "1 1 32ch" }}>
              Finish signing in to Google in your browser. This updates by itself when you're done. If Google says it hasn't verified the app, that's
              expected: it's your own key, so choose Continue.
              {authUrl ? (
                <>
                  {" "}
                  <a href={authUrl} target="_blank" rel="noopener noreferrer">
                    Open the sign-in page again
                  </a>
                </>
              ) : null}
            </p>
            <button
              type="button"
              className="btn btn--quiet"
              onClick={() => void cancelSignIn()}
              title={accounts.length ? "Stops waiting for Google. Accounts already connected stay." : "Stops waiting for Google, so you can fix the key and try again."}
            >
              Cancel sign-in
            </button>
          </div>
        ) : null}

        {status !== null && accounts.length === 0 && !pending ? (
          <>
            <p style={hint}>Google asks you to make your own private key, so no company sits between you and your mail. Each step opens in your browser:</p>
            <ol style={{ ...hint, paddingInlineStart: "var(--s-5)" }}>
              {GOOGLE_STEPS.map((s) => (
                <li key={s.href} style={{ marginBlockEnd: "var(--s-1)" }}>
                  <a href={s.href} target="_blank" rel="noopener noreferrer">
                    {s.label} ↗
                  </a>
                  : {s.detail}
                </li>
              ))}
              <li>Connect below. Google will say it hasn't verified this app: that's expected, because the key is yours. Choose Continue.</li>
            </ol>
            <form onSubmit={connect} className="inline-form">
              <input
                aria-label="Key ID from Google"
                placeholder="Key ID"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                style={{ flex: 2, minInlineSize: "180px" }}
              />
              <input
                aria-label="Key password from Google"
                placeholder="Key password"
                type="password"
                autoComplete="off"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                style={{ flex: 1, minInlineSize: "140px" }}
              />
              <button type="submit" className="btn btn--primary" disabled={busy || !clientId.trim() || !clientSecret.trim()}>
                {busy ? "Opening…" : "Connect Gmail"}
              </button>
            </form>
            <p style={hint}>Google asks you to sign in again every 7 days for a personal key. When it does, choose Reconnect here.</p>
          </>
        ) : null}
      </div>
    </details>
  );
}
