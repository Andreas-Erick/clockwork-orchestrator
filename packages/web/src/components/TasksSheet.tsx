import type { TaskSummary } from "@co/core";
import { TASKS_PAGE, api } from "../api/client.ts";
import { formatRelative } from "../lib/format.ts";
import { useModalDialog, useOlderPages } from "../lib/hooks.ts";
import { firstCursor, withoutShown } from "../lib/older-pages.ts";
import { TASK_ICON, sortTasks, taskLine } from "../lib/task-list.ts";
import { OlderButton } from "./OlderButton.tsx";

interface Props {
  readonly open: boolean;
  readonly runs: readonly TaskSummary[];
  readonly onOpenRun: (id: string) => void;
  readonly onNewTask: () => void;
  readonly onOpenSchedules: () => void;
  readonly onOpenOutcomes: () => void;
  readonly onClose: () => void;
}

/** Every task handed to the AI, the ones waiting for the user first. */
export function TasksSheet({ open, runs, onOpenRun, onNewTask, onOpenSchedules, onOpenOutcomes, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const { older, hasOlder, state, showOlder } = useOlderPages(open, firstCursor(runs, TASKS_PAGE), (before) => api.tasks(before).then((r) => ({ items: r.tasks, nextBefore: r.nextBefore })));
  const listed = [...sortTasks(runs), ...withoutShown(older, runs)];
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="tasks-title" style={{ inlineSize: "min(680px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="tasks-title">Tasks</h2>
              <p style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-small)", color: "var(--ink-2)" }}>
                Work you hand to the AI. It writes a plan first and asks before it changes anything.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>
          <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
            <button type="button" className="btn btn--primary" onClick={onNewTask}>
              New task
            </button>
            <button type="button" className="btn" onClick={onOpenSchedules}>
              Scheduled tasks…
            </button>
            <button type="button" className="btn btn--quiet" onClick={onOpenOutcomes}>
              What came of it
            </button>
          </div>
          {runs.length === 0 ? (
            <p className="panel-card__meta">No tasks yet. For example: “Read the notes in my folder and list what is still open.”</p>
          ) : (
            <ul className="panel-card__list">
              {listed.map((r) => (
                <li key={r.id}>
                  <button type="button" className="panel-card__row" title={r.goal} onClick={() => onOpenRun(r.id)}>
                    <span className="panel-card__row-icon" data-state={r.state} aria-hidden="true">
                      {TASK_ICON[r.state]}
                    </span>
                    <span className="panel-card__row-title">{r.goal}</span>
                    <span className="panel-card__row-meta">
                      {taskLine(r)} · {formatRelative(r.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
              {hasOlder ? <OlderButton what="tasks" state={state} onClick={() => void showOlder()} /> : null}
            </ul>
          )}
        </div>
      ) : null}
    </dialog>
  );
}
