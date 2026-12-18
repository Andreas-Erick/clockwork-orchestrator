import { useEffect, useState, type FormEvent } from "react";
import { ApiError, api, type WebStatus } from "../api/client.ts";
import { useArmed } from "../lib/hooks.ts";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** Where web-research tasks can search, and the optional Brave key for searching the whole web (ADR-0014). */
export function WebResearchSection({
  open,
  onError,
  defaultOpen,
}: {
  readonly open: boolean;
  readonly onError: (message: string | null) => void;
  /** Expanded when the sheet was opened to set up web research. */
  readonly defaultOpen?: boolean;
}) {
  const [status, setStatus] = useState<WebStatus | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const load = () => {
    setLoadFailed(false);
    void api
      .webStatus()
      .then(setStatus)
      .catch(() => setLoadFailed(true));
  };
  useEffect(() => {
    if (open) load();
  }, [open]);

  const ready = status?.sources.filter((s) => s.available).length ?? 0;
  const total = status?.sources.length ?? 0;
  return (
    <details className="receipt receipt--section" open={defaultOpen || undefined}>
      <summary>
        <span>Web research · {status ? `${ready} of ${total} places to search ready` : loadFailed ? "couldn't check" : "checking…"}</span>
        <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>Academic papers work without any setup</span>
      </summary>
      <div className="receipt__body">
        <p style={hint}>
          A task goes online only when you tick "Allow web research" for it, and each search and page it opens asks you first. Academic papers,
          preprints and Wikipedia need no account.
        </p>
        {status ? (
          <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }}>
            {status.sources.map((s) => (
              <li key={s.id}>
                {s.label} <span className={s.available ? "pill pill--ok" : "pill"}>{s.available ? "ready" : "needs a free key"}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {!status ? (
          loadFailed ? (
            <p style={hint}>
              Couldn't check the search settings.{" "}
              <button type="button" className="btn btn--quiet" onClick={load}>
                Try again
              </button>
            </p>
          ) : (
            <p style={hint} role="status">
              Checking…
            </p>
          )
        ) : (
          <>
            <SearchKey
              service="brave"
              name="Brave Search"
              page="https://brave.com/search/api/"
              why="Optional: to search the whole web, not just academic sources, add a free Brave Search key."
              without="You'd need to paste the key again to search the whole web."
              configured={status.braveConfigured}
              onStatus={setStatus}
              onError={onError}
            />
            <SearchKey
              service="openalex"
              name="OpenAlex"
              page="https://openalex.org/settings/api-key"
              why="Optional: without a key, OpenAlex allows only a small number of paper searches a day. A free key raises that limit."
              without="Paper searches would go back to the small daily limit."
              configured={status.openalexConfigured}
              onStatus={setStatus}
              onError={onError}
            />
          </>
        )}
      </div>
    </details>
  );
}

/** One optional search key: saved encrypted on this PC, shown only as present or absent. */
function SearchKey({
  service,
  name,
  page,
  why,
  without,
  configured,
  onStatus,
  onError,
}: {
  readonly service: "brave" | "openalex";
  readonly name: string;
  readonly page: string;
  readonly why: string;
  readonly without: string;
  readonly configured: boolean;
  readonly onStatus: (s: WebStatus) => void;
  readonly onError: (message: string | null) => void;
}) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const { armed, arm, disarm, confirmable } = useArmed();
  const removeArmed = armed !== null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !key.trim()) return;
    setBusy(true);
    onError(null);
    try {
      onStatus(await api.setSearchKey(service, key.trim()));
      setKey("");
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't save the key.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirmable("remove")) return arm("remove");
    disarm();
    try {
      await api.clearSearchKey(service);
      onStatus(await api.webStatus());
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't remove the key.");
    }
  };

  if (configured) {
    return (
      <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
        <span style={hint}>Your {name} key is saved, encrypted on this PC.</span>
        <button type="button" className={removeArmed ? "btn btn--danger" : "btn btn--quiet"} title={without} onClick={() => void remove()}>
          <TwoStepLabel armed={removeArmed} idle="Remove key" confirm="Confirm remove" />
        </button>
      </div>
    );
  }
  return (
    <>
      <p style={hint}>
        {why}{" "}
        <a href={page} target="_blank" rel="noopener noreferrer">
          Get a free key ↗
        </a>
      </p>
      <form onSubmit={(e) => void save(e)} className="inline-form">
        <input
          aria-label={`${name} key`}
          type="password"
          autoComplete="off"
          placeholder={`Paste your ${name} key`}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          style={{ flex: 1, minInlineSize: "200px" }}
        />
        <button type="submit" className="btn" disabled={busy || !key.trim()}>
          {busy ? "Saving…" : "Save key"}
        </button>
      </form>
    </>
  );
}
