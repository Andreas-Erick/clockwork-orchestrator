import { useEffect, useState } from "react";
import type { LessonsReply } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useArmed } from "../lib/hooks.ts";
import { LESSON_KIND_LABELS, monthLine } from "../lib/lesson-view.ts";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** Everything kept from the user's edits (ADR-0025), with delete. Nothing else is stored about how they write. */
export function LessonsSection({ open, onError }: { readonly open: boolean; readonly onError: (message: string | null) => void }) {
  const [data, setData] = useState<LessonsReply | null>(null);
  const [failed, setFailed] = useState(false);
  const { armed, arm, disarm, confirmable } = useArmed();

  const load = () => {
    setFailed(false);
    void api
      .lessons()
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

  const count = data?.lessons.length ?? 0;
  return (
    <details className="receipt receipt--section">
      <summary>
        <span>Learned from your edits · {data ? `${count} example${count === 1 ? "" : "s"}` : failed ? "couldn't check" : "checking…"}</span>
      </summary>
      <div className="receipt__body">
        <p style={hint}>
          When you change an email draft before approving it, or tick “Remember these changes” in Edit text, both versions are kept on this computer. The
          two most similar ones are shown to the AI next time. Drafts from sensitive folders are never kept.
        </p>
        {failed ? (
          <button type="button" className="btn btn--quiet" onClick={load}>
            Try again
          </button>
        ) : null}
        {data?.months.length ? (
          <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }}>
            {data.months.slice(0, 6).map((m) => (
              <li key={`${m.month}|${m.kind}`}>{monthLine(m)}</li>
            ))}
          </ul>
        ) : null}
        {data && count === 0 ? <p style={hint}>Nothing yet. Change an email draft before approving it, or tick “Remember these changes” in Edit text.</p> : null}
        {data?.lessons.map((l) => (
          <details key={l.id}>
            <summary style={{ overflowWrap: "anywhere" }}>
              {LESSON_KIND_LABELS[l.kind]} · {l.topic || l.audience || "no subject"} · {new Date(l.createdAt).toLocaleDateString()}
            </summary>
            <strong>Draft</strong>
            <pre className="gate__diff" style={{ whiteSpace: "pre-wrap" }}>{l.draft}</pre>
            <strong>Your version</strong>
            <pre className="gate__diff" style={{ whiteSpace: "pre-wrap" }}>{l.approved}</pre>
            {button(l.id, "Delete", "Delete this example", () => api.removeLesson(l.id))}
          </details>
        ))}
        {data && (count > 0 || data.months.length > 0) ? <div>{button("all", "Delete everything", "Delete all examples and counts", () => api.removeAllLessons())}</div> : null}
      </div>
    </details>
  );
}
