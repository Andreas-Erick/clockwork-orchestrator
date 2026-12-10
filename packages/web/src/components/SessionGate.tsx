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
        <h1>One quick security step</h1>
        <p>
          To keep other apps on this PC out, Clockwork printed a sign-in link in the window where you started it (it starts with <code>http://…/#co_token=</code>). Click
          that link, or paste the long code after <code>co_token=</code> here.
        </p>
        <p
          style={{ fontSize: "var(--fs-meta)" }}
          title="If you set CO_TOKEN yourself, use that value. Otherwise the code is in data/local-token."
        >
          (It&apos;s also saved in the app&apos;s data folder, in a file named local-token.)
        </p>
        <div className="field">
          <label htmlFor="token">Sign-in code</label>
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
