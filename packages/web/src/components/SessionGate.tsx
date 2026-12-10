import { useState, type FormEvent } from "react";
import { ApiError, api } from "../api/client.ts";
import { Mark } from "./Mark.tsx";

export function SessionGate({ onSignedIn }: { onSignedIn: () => void }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pending || !token.trim()) return;
    setPending(true);
    setError(null);
    try {
      await api.signIn(token.trim());
      onSignedIn();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't sign in.");
    } finally {
      setPending(false);
    }
  };

  return (
    <main className="gate-screen">
      <form className="gate-card" onSubmit={(e) => void submit(e)}>
        <Mark className="escapement__mark" />
        <h1>Enter the server token</h1>
        <p>
          This Clockwork server asks for a token. Open the sign-in link it printed when it started, or paste the token here: it's CO_TOKEN if you set one, otherwise the
          contents of <code>data/local-token</code>.
        </p>
        <div className="field">
          <label htmlFor="token">Token</label>
          <input id="token" type="password" autoComplete="current-password" autoFocus value={token} onChange={(e) => (setToken(e.target.value), setError(null))} aria-invalid={error !== null} aria-describedby={error ? "token-error" : undefined} />
          {error ? (
            <span id="token-error" className="field__error" role="alert">
              {error}
            </span>
          ) : null}
        </div>
        <button type="submit" className="btn btn--primary" disabled={pending || !token.trim()}>
          {pending ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
