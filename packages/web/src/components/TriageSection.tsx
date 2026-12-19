import { useEffect, useState } from "react";
import { describeLabelChange, type TriageReply } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useArmed } from "../lib/hooks.ts";
import { triageLine } from "../lib/triage-view.ts";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** The user's own label decisions (ADR-0028), with delete. */
export function TriageSection({ open, onError }: { readonly open: boolean; readonly onError: (message: string | null) => void }) {
  const [data, setData] = useState<TriageReply | null>(null);
  const [failed, setFailed] = useState(false);
  const { armed, arm, disarm, confirmable } = useArmed();

  const load = () => {
    setFailed(false);
    void api
      .triage()
      .then(setData)
      .catch(() => setFailed(true));
  };
  useEffect(() => {
    if (open) load();
  }, [open]);

  const remove = async (key: string, action: () => Promise<unknown>) => {
    if (!confirmable(key)) return arm(key);
    disarm();
    try {
      await action();
      load();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't delete that.");
    }
  };
  const button = (key: string, idle: string, label: string, action: () => Promise<unknown>) => (
    <button type="button" className={armed === key ? "btn btn--danger" : "btn btn--quiet"} aria-label={armed === key ? `Confirm: ${label}` : label} onClick={() => void remove(key, action)}>
      <TwoStepLabel armed={armed === key} idle={idle} confirm="Confirm delete" />
    </button>
  );

  return (
    <details className="receipt receipt--section">
      <summary>
        <span>How you sort email · {data ? `${data.total} decision${data.total === 1 ? "" : "s"}` : failed ? "couldn't check" : "checking…"}</span>
      </summary>
      <div className="receipt__body">
        <p style={hint}>
          When you change the labels a task proposes, or tick that they're right, your choice is kept on this computer: the sender and which words the
          email had, not its text. Later proposals show what you usually choose. Nothing is labelled, hidden or archived because of it without your
          approval. Sensitive folders are never used.
        </p>
        {failed ? (
          <button type="button" className="btn btn--quiet" onClick={load}>
            Try again
          </button>
        ) : null}
        {data ? <p style={hint}>{triageLine(data)}</p> : null}
        {data?.entries.length ? (
          <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-1)", maxBlockSize: "40vh", overflow: "auto" }}>
            {data.entries.map((e) => (
              <li key={e.id} style={{ display: "flex", flexWrap: "wrap", gap: "var(--s-2)", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
                  {e.sender}: {describeLabelChange(e.chosen)} · {new Date(e.createdAt).toLocaleDateString()}
                </span>
                {button(e.id, "Delete", `Delete the decision about ${e.sender}`, () => api.removeTriage(e.id))}
              </li>
            ))}
          </ul>
        ) : null}
        {data?.total ? <div>{button("all", "Delete everything", "Delete all decisions", () => api.removeAllTriage())}</div> : null}
      </div>
    </details>
  );
}
