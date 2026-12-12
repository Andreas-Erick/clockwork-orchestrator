import { useEffect, useState, type FormEvent } from "react";
import type { GmailStatus } from "@co/core";
import { ApiError, api } from "../api/client.ts";

const POLL_MS = 2_000;
const inputStyle = { background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" } as const;
const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** Connects a Gmail mailbox for delegated tasks (ADR-0009): read and search freely, labels and drafts behind approval. */
export function GmailSection({ open, onError }: { readonly open: boolean; readonly onError: (message: string | null) => void }) {
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [disconnectArmed, setDisconnectArmed] = useState(false);

  useEffect(() => {
    if (!open) return;
    void api
      .gmailStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, [open]);

  // While the browser sign-in is open, the server is the one that hears back from Google: watch it for the result.
  const waiting = open && status?.state === "pending";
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
      setStatus((s) => ({ state: "pending", email: s?.email ?? null, error: null }));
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

  const disconnect = async () => {
    if (!disconnectArmed) {
      setDisconnectArmed(true);
      window.setTimeout(() => setDisconnectArmed(false), 4_000);
      return;
    }
    setDisconnectArmed(false);
    try {
      await api.disconnectGmail();
      setStatus({ state: "disconnected", email: null, error: null });
      setAuthUrl(null);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't disconnect Gmail.");
    }
  };

  const state = status?.state ?? "disconnected";
  const summary =
    state === "connected" ? `connected as ${status?.email}` : state === "expired" ? "sign-in expired" : state === "pending" ? "waiting for sign-in" : "not connected";

  return (
    <details className="receipt">
      <summary>
        <span>Gmail · {summary}</span>
        <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>Let tasks work in your inbox</span>
      </summary>
      <div className="receipt__body">
        <p style={hint}>
          Tasks can search and read your mail. Adding labels, archiving and saving reply drafts each wait for your approval. Clockwork never sends or
          deletes email: you send drafts yourself from Gmail.
        </p>

        {status?.error ? (
          <div className="notice" role="status">
            <p>{status.error}</p>
          </div>
        ) : null}

        {state === "connected" ? (
          <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
            <span className="pill pill--ok">Connected</span>
            <span style={{ overflowWrap: "anywhere" }}>{status?.email}</span>
            <button
              type="button"
              className={disconnectArmed ? "btn btn--danger" : "btn btn--quiet"}
              style={{ marginInlineStart: "auto" }}
              onClick={() => void disconnect()}
            >
              {disconnectArmed ? "Confirm disconnect" : "Disconnect"}
            </button>
          </div>
        ) : null}

        {state === "expired" ? (
          <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
            <span className="pill pill--warn">Sign in again</span>
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void startSignIn(api.reconnectGmail)}>
              {busy ? "Opening…" : "Reconnect"}
            </button>
            <button type="button" className="btn btn--quiet" onClick={() => void disconnect()}>
              {disconnectArmed ? "Confirm disconnect" : "Disconnect"}
            </button>
          </div>
        ) : null}

        {state === "pending" ? (
          <p role="status" style={{ margin: 0 }}>
            Finish signing in to Google in your browser. This updates by itself when you're done.
            {authUrl ? (
              <>
                {" "}
                <a href={authUrl} target="_blank" rel="noopener noreferrer">
                  Open the sign-in page again
                </a>
              </>
            ) : null}
          </p>
        ) : null}

        {state === "disconnected" ? (
          <>
            <ol style={{ ...hint, paddingInlineStart: "var(--s-5)" }}>
              <li>In Google Cloud Console, create a project and turn on the Gmail API.</li>
              <li>Under OAuth consent screen (Google Auth Platform), choose External and add your own address as a test user.</li>
              <li>Under Credentials, create an OAuth client ID of type Desktop app, then paste its ID and secret here.</li>
            </ol>
            <form onSubmit={connect} style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
              <input
                aria-label="OAuth client ID"
                placeholder="Client ID (…apps.googleusercontent.com)"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                style={{ flex: 2, minInlineSize: "220px", ...inputStyle }}
              />
              <input
                aria-label="OAuth client secret"
                placeholder="Client secret"
                type="password"
                autoComplete="off"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                style={{ flex: 1, minInlineSize: "160px", ...inputStyle }}
              />
              <button type="submit" className="btn btn--primary" disabled={busy || !clientId.trim() || !clientSecret.trim()}>
                {busy ? "Opening…" : "Connect Gmail"}
              </button>
            </form>
            <p style={hint}>
              While your Google app is in Testing mode, Google signs it out after 7 days. Then choose Reconnect here.
            </p>
          </>
        ) : null}
      </div>
    </details>
  );
}
