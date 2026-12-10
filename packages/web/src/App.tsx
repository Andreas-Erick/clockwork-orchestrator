import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "./api/client.ts";
import { Desk } from "./components/Desk.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { Mark } from "./components/Mark.tsx";
import { SessionGate } from "./components/SessionGate.tsx";
import { readSignInLink } from "./lib/session-link.ts";

type Boot = { kind: "checking" } | { kind: "signin" } | { kind: "ready" } | { kind: "offline"; message: string };

export function App() {
  const [boot, setBoot] = useState<Boot>({ kind: "checking" });

  const check = useCallback(async () => {
    try {
      const link = readSignInLink(window.location.hash);
      if (link.token) {
        window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}${link.rest}`);
        // A stale link just falls through to the sign-in screen below.
        await api.signIn(link.token).catch(() => undefined);
      }
      const s = await api.session();
      setBoot(s.authRequired && !s.authenticated ? { kind: "signin" } : { kind: "ready" });
    } catch (err) {
      setBoot({ kind: "offline", message: err instanceof ApiError ? err.message : "Can't reach the Clockwork server." });
    }
  }, []);

  useEffect(() => void check(), [check]);

  if (boot.kind === "checking")
    return (
      <main className="gate-screen" aria-busy="true">
        <div role="status" style={{ display: "grid", justifyItems: "center", gap: "var(--s-3)", color: "var(--ink-2)", fontSize: "var(--fs-small)" }}>
          <Mark className="escapement__mark" />
          <span>Starting Clockwork…</span>
        </div>
      </main>
    );
  if (boot.kind === "signin") return <SessionGate onSignedIn={() => setBoot({ kind: "ready" })} />;
  if (boot.kind === "offline")
    return (
      <main className="gate-screen">
        <div className="gate-card" role="alert">
          <h1>The server isn't answering</h1>
          <p>{boot.message}</p>
          <button type="button" className="btn btn--primary" onClick={() => void check()}>
            Try again
          </button>
        </div>
      </main>
    );
  return (
    <ErrorBoundary>
      <Desk />
    </ErrorBoundary>
  );
}
