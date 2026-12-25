import { useEffect, useState } from "react";
import { describeLabelChange, type DecideToolCallBody, type OutsideContent, type ReviewRun, type ToolCallRecord } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { draftsOf, labelDecision, labelGroups, leftAlone, reviewLine, type LabelGroup, type LabelItem } from "../lib/review-view.ts";
import { usualTitle } from "../lib/triage-view.ts";
import { ApprovalGate, OutsideNote } from "./RunLedger.tsx";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

interface Props {
  readonly open: boolean;
  /** Null until the first load. */
  readonly runs: readonly ReviewRun[] | null;
  /** Reads the list again after a decision, and after one that couldn't be carried out. */
  readonly onChanged: () => void;
  readonly onOpenRun: (id: string) => void;
  readonly onClose: () => void;
}

/** What scheduled runs prepared in the mailbox (ADR-0030). Nothing here has happened yet. */
export function ReviewSheet({ open, runs, onChanged, onOpenRun, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  // Seeing a run here counts as opening its result.
  const ids = open ? (runs ?? []).map((r) => r.task.id).join() : "";
  useEffect(() => {
    for (const id of ids.split(",").filter(Boolean)) void api.markTaskOpened(id).catch(() => undefined);
  }, [ids]);

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="review-title" style={{ inlineSize: "min(780px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="review-title">Review email changes</h2>
              <p className="panel-card__meta" style={{ marginBlockStart: "var(--s-1)" }}>
                Your scheduled tasks prepared these. Nothing in your mailbox has changed yet, and drafts are never sent for you.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>
          {error ? (
            <div className="turn__error" role="alert">
              <p>{error}</p>
              <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          ) : null}
          {runs === null ? (
            <p className="panel-card__meta">Loading…</p>
          ) : runs.length === 0 ? (
            <p className="panel-card__meta" role="status">
              All done. Nothing is waiting for you.
            </p>
          ) : (
            runs.map((r) => <RunReview key={r.task.id} run={r} onError={setError} onChanged={onChanged} onOpenRun={onOpenRun} />)
          )}
        </div>
      ) : null}
    </dialog>
  );
}

function RunReview({ run, onError, onChanged, onOpenRun }: { readonly run: ReviewRun; readonly onError: (m: string | null) => void; readonly onChanged: () => void; readonly onOpenRun: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  /** "<item id>:<email id>" of emails taken out of a label change. */
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const dismiss = useArmed();
  const groups = labelGroups(run.items);
  const drafts = draftsOf(run.items);
  const missed = leftAlone(run);
  const labelItems = groups.flatMap((g) => g.items);

  /** One after another: Gmail limits parallel changes, and the first problem stops the rest where the user can see it. */
  const decideAll = async (items: readonly ToolCallRecord[], decisionFor: (c: ToolCallRecord) => DecideToolCallBody) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      for (const c of items) await api.decide(c.id, decisionFor(c));
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't make that change. It's still here.");
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const approveLabels = (items: readonly LabelItem[]) => decideAll(items, (c) => labelDecision(items.find((i) => i.id === c.id)!, unticked));
  const toggle = (key: string) =>
    setUnticked((cur) => {
      const next = new Set(cur);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <section className="review" aria-label={run.task.goal} aria-busy={busy}>
      <header>
        <h3 className="review__line">{reviewLine(run, new Date())}</h3>
        <p className="panel-card__meta review__goal">
          {run.task.goal}{" "}
          <button type="button" className="btn btn--quiet" onClick={() => onOpenRun(run.task.id)}>
            Open the task
          </button>
        </p>
      </header>
      {run.error ? (
        <div className="notice" role="note">
          <p>The task stopped before it was done, so some emails may be missing here. {run.error}</p>
        </div>
      ) : null}

      {groups.length > 0 ? (
        <div className="review__part">
          <div className="review__head">
            <h4>Labels</h4>
            {groups.length > 1 ? (
              <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void approveLabels(labelItems)}>
                Make all label changes
              </button>
            ) : null}
          </div>
          {groups.map((g) => (
            <LabelCard key={g.key} group={g} outside={run.outside} unticked={unticked} onToggle={toggle} busy={busy} onApprove={() => void approveLabels(g.items)} onDismiss={() => void decideAll(g.items, () => ({ decision: "deny" }))} />
          ))}
        </div>
      ) : null}

      {drafts.length > 0 ? <Drafts drafts={drafts} outside={run.outside} onError={onError} onChanged={onChanged} /> : null}

      {run.emails.length > 0 ? (
        <details className="review__missed">
          <summary>
            {missed.length === 0 ? "The task proposed something for every email it saw" : `${missed.length} email${missed.length === 1 ? "" : "s"} it left alone. Worth a look: it may have missed one`}
          </summary>
          <ul className="gate__list">
            {missed.map((m) => (
              <li key={`${m.account}:${m.id}`}>
                {m.subject || "(no subject)"}{" "}
                <span className="muted">
                  · {m.from} · {m.date.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="review__end">
        <button
          type="button"
          className={dismiss.armed ? "btn btn--danger" : "btn btn--quiet"}
          disabled={busy}
          onClick={() => {
            if (!dismiss.confirmable("rest")) return dismiss.arm("rest");
            dismiss.disarm();
            void decideAll(run.items, () => ({ decision: "deny" }));
          }}
        >
          <TwoStepLabel armed={dismiss.armed !== null} idle="Dismiss everything here" confirm="Confirm: dismiss, change nothing" />
        </button>
      </div>
    </section>
  );
}

function LabelCard({
  group,
  outside,
  unticked,
  onToggle,
  busy,
  onApprove,
  onDismiss,
}: {
  readonly group: LabelGroup;
  readonly outside: ReviewRun["outside"];
  readonly unticked: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly busy: boolean;
  readonly onApprove: () => void;
  readonly onDismiss: () => void;
}) {
  const emails = group.items.flatMap((c) => c.preview.messages.map((m) => ({ key: `${c.id}:${m.id}`, email: m, usual: c.preview.usual?.find((u) => u.id === m.id) })));
  const kept = emails.filter((e) => !unticked.has(e.key)).length;
  // Proposals made one after another usually read the same emails first, so the same note isn't repeated.
  const notes = [...new Map(group.items.flatMap((c) => (outside[c.id] ? [[JSON.stringify(outside[c.id]), outside[c.id]!] as [string, OutsideContent]] : []))).values()];
  return (
    <section className="gate" role="group" aria-label={`Label change: ${group.change}`}>
      <h5 className="gate__title">{group.change}</h5>
      {notes.map((n, i) => (
        <OutsideNote key={i} content={n} />
      ))}
      <fieldset className="gate__checks">
        <legend>
          Untick an email to leave it as it is · <code>{group.account}</code>
        </legend>
        {emails.map(({ key, email, usual }) => (
          <label key={key} className="toggle toggle--block" style={{ overflowWrap: "anywhere" }}>
            <input type="checkbox" checked={!unticked.has(key)} disabled={busy} onChange={() => onToggle(key)} />
            <span>
              {email.subject || "(no subject)"} · {email.from}
              {usual?.differs ? (
                <>
                  {" "}
                  <span className="pill pill--warn pill--wrap" title={usualTitle(usual)}>
                    You usually chose: {describeLabelChange(usual.change)}
                  </span>
                </>
              ) : null}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="gate__actions">
        <button type="button" className="btn btn--primary" disabled={busy || kept === 0} onClick={onApprove}>
          {kept === 0 ? "Nothing ticked" : `Change ${kept} email${kept === 1 ? "" : "s"}`}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onDismiss}>
          Don't change these
        </button>
      </div>
    </section>
  );
}

/** Drafts are read one at a time. The closed ones stay mounted, so a half-edited reply survives a look at another. */
function Drafts({ drafts, outside, onError, onChanged }: { readonly drafts: readonly ToolCallRecord[]; readonly outside: ReviewRun["outside"]; readonly onError: (m: string | null) => void; readonly onChanged: () => void }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const current = drafts.some((d) => d.id === chosen) ? chosen : (drafts[0]?.id ?? null);
  return (
    <div className="review__part">
      <div className="review__head">
        <h4>Drafts</h4>
        <span className="panel-card__meta num">{drafts.length} to read</span>
      </div>
      <ul className="review__drafts">
        {drafts.map((d) => {
          const p = d.preview;
          if (p.kind !== "email_draft") return null;
          const shown = d.id === current;
          return (
            <li key={d.id}>
              {shown ? null : (
                <button type="button" className="panel-card__row" title={p.subject} onClick={() => setChosen(d.id)}>
                  <span className="panel-card__row-title">
                    {p.subject || "(no subject)"} <span className="muted">· to {p.to.join(", ")}</span>
                  </span>
                  {p.newer ? <span className="pill pill--warn">newer message</span> : null}
                  <span className="panel-card__row-meta">Read</span>
                </button>
              )}
              <div hidden={!shown}>
                <ApprovalGate call={d} onError={onError} outside={outside[d.id] ?? null} onSettled={onChanged} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
