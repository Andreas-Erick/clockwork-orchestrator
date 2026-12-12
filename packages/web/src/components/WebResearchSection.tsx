import { useEffect, useState, type FormEvent } from "react";
import { ApiError, api, type WebStatus } from "../api/client.ts";

const inputStyle = { background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" } as const;
const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** Which sources web-research tasks can use, and the optional Brave Search key for general web search (ADR-0014). */
export function WebResearchSection({ open, onError }: { readonly open: boolean; readonly onError: (message: string | null) => void }) {
  const [status, setStatus] = useState<WebStatus | null>(null);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    void api
      .webStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, [open]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !key.trim()) return;
    setBusy(true);
    onError(null);
    try {
      setStatus(await api.setBraveKey(key.trim()));
      setKey("");
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't save the key.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try {
      await api.clearBraveKey();
      setStatus(await api.webStatus());
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't remove the key.");
    }
  };

  const available = status?.sources.filter((s) => s.available).length ?? 0;
  return (
    <details className="receipt">
      <summary>
        <span>Web research · {status ? `${available} source${available === 1 ? "" : "s"}` : "…"}</span>
        <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>For tasks you start with "Web research"</span>
      </summary>
      <div className="receipt__body">
        <p style={hint}>
          Tasks only go online when you tick "Web research" for that task, and every search and page read asks you first. Scholarly sources need no
          account. General web search uses your own Brave Search API key (free tier at brave.com/search/api), kept encrypted on this PC.
        </p>
        {status ? (
          <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }}>
            {status.sources.map((s) => (
              <li key={s.id}>
                {s.label} <span className={s.available ? "pill pill--ok" : "pill"}>{s.available ? "ready" : "needs a key"}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {status?.braveConfigured ? (
          <div>
            <button type="button" className="btn btn--quiet" onClick={() => void remove()}>
              Remove Brave key
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void save(e)} style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
            <input aria-label="Brave Search API key" type="password" autoComplete="off" placeholder="Brave Search API key (optional)" value={key} onChange={(e) => setKey(e.target.value)} style={{ flex: 1, minInlineSize: "220px", ...inputStyle }} />
            <button type="submit" className="btn" disabled={busy || !key.trim()}>
              {busy ? "Saving…" : "Save key"}
            </button>
          </form>
        )}
      </div>
    </details>
  );
}
