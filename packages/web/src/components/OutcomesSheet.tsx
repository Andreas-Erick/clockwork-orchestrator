import { useEffect, useState } from "react";
import type { OutcomeWeek, OutcomesReply } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useModalDialog } from "../lib/hooks.ts";

const ROWS: readonly { readonly heading: string; readonly rows: readonly { readonly label: string; readonly of: keyof Omit<OutcomeWeek, "from"> }[] }[] = [
  { heading: "Tasks", rows: [{ label: "Finished", of: "tasksFinished" }, { label: "Failed", of: "tasksFailed" }, { label: "Stopped by you", of: "tasksStopped" }] },
  { heading: "Scheduled starts", rows: [{ label: "On time", of: "startedOnTime" }, { label: "Late (PC off or asleep)", of: "startedLate" }, { label: "Didn't start", of: "skipped" }] },
  { heading: "Email drafts", rows: [{ label: "Kept as written", of: "draftsKept" }, { label: "Changed by you", of: "draftsEdited" }, { label: "Refused", of: "draftsRefused" }] },
  { heading: "Label changes", rows: [{ label: "Kept as proposed", of: "labelsKept" }, { label: "Changed by you", of: "labelsEdited" }, { label: "Refused", of: "labelsRefused" }] },
  { heading: "Chats", rows: [{ label: "Started", of: "chats" }] },
];

/** What came of the work in the last four weeks, misses next to hits. Counted on this PC; sent nowhere. */
export function OutcomesSheet({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  const ref = useModalDialog(open, onClose);
  const [data, setData] = useState<OutcomesReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setError(null);
    void api
      .outcomes()
      .then(setData)
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Couldn't count your results."));
  }, [open]);
  const weekName = (w: OutcomeWeek, i: number) => (i === 0 ? "Last 7 days" : `From ${new Date(w.from).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`);
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="outcomes-title" style={{ inlineSize: "min(680px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="outcomes-title">What came of it</h2>
              <p className="panel-card__meta" style={{ marginBlockStart: "var(--s-1)" }}>
                The last four weeks, counted from what's saved on this PC. Nothing is sent anywhere.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>
          {error ? (
            <p className="field__error" role="alert">
              {error}
            </p>
          ) : data === null ? (
            <p className="panel-card__meta">Counting…</p>
          ) : (
            <>
              <div style={{ overflowX: "auto" }}>
                <table className="outcomes num">
                  <thead>
                    <tr>
                      <td />
                      {data.weeks.map((w, i) => (
                        <th key={w.from} scope="col">
                          {weekName(w, i)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  {ROWS.map((group) => (
                    <tbody key={group.heading}>
                      <tr>
                        <th scope="rowgroup" colSpan={data.weeks.length + 1} className="outcomes__group">
                          {group.heading}
                        </th>
                      </tr>
                      {group.rows.map((r) => (
                        <tr key={r.of}>
                          <th scope="row">{r.label}</th>
                          {data.weeks.map((w) => (
                            <td key={w.from} data-zero={w[r.of] === 0}>
                              {w[r.of]}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  ))}
                </table>
              </div>
              {data.reviewMinutes !== null ? (
                <p className="panel-card__meta">
                  From opening a scheduled result to your last decision about it: {data.reviewMinutes} minutes, the middle of {data.reviewedRuns} result{data.reviewedRuns === 1 ? "" : "s"}.
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </dialog>
  );
}
