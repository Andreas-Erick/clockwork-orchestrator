import { useEffect, useState, type FormEvent } from "react";
import { UNOPENED_BEFORE_ASKING, describeSchedule, nextOccurrence, type ModelRoles, type ProviderId, type Schedule } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { DAY_PRESETS, WEEK, nextRunLabel } from "../lib/schedule-view.ts";
import { BackgroundSettings } from "./BackgroundSettings.tsx";
import { FolderPicker, type FolderControls } from "./FolderPicker.tsx";
import { NeedsModel } from "./NeedsModel.tsx";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

interface Props {
  readonly open: boolean;
  /** The task text in the composer, offered as the new schedule's goal. */
  readonly initialGoal: string;
  readonly folders: FolderControls;
  readonly onGetModel: () => void;
  readonly planner: { readonly provider: ProviderId; readonly model: string } | null;
  readonly roles: ModelRoles | undefined;
  /** Whether tasks started now may search the web; the starting value for a new schedule. */
  readonly webResearch: boolean;
  readonly onOpenRun: (taskId: string) => void;
  readonly onClose: () => void;
}

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** Scheduled tasks (ADR-0016): save a task to start on its own at a set time, and manage the saved ones. */
export function ScheduleSheet(props: Props) {
  const { open, onClose } = props;
  const ref = useModalDialog(open, onClose);
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  const [time, setTime] = useState("08:00");
  const [days, setDays] = useState<readonly number[]>([1, 2, 3, 4, 5]);
  const [startWithoutAsking, setStartWithoutAsking] = useState(true);
  const [webResearch, setWebResearch] = useState(props.webResearch);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    // Without a new task text, keep what was typed: the user may be back from adding a folder.
    if (props.initialGoal.trim()) setGoal(props.initialGoal.trim());
    setWebResearch(props.webResearch);
    setError(null);
    void api
      .schedules()
      .then((r) => setSchedules(r.schedules))
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Couldn't load your schedules."));
    // The composer can't change while this modal is open, so initialGoal only matters when it opens.
  }, [open, props.initialGoal]);

  const { workspaces, workspaceId } = props.folders;
  const toggleDay = (d: number) => setDays((cur) => (cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort((a, b) => a - b)));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !props.planner || !workspaceId) return;
    setSaving(true);
    setError(null);
    try {
      const { schedule } = await api.createSchedule({
        goal,
        workspaceId,
        ...props.planner,
        ...(props.roles ? { roles: props.roles } : {}),
        ...(webResearch ? { webResearch: true } : {}),
        time,
        days: [...days],
        startWithoutAsking,
      });
      setSchedules((cur) => [...(cur ?? []), schedule]);
      setGoal("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save the schedule.");
    } finally {
      setSaving(false);
    }
  };

  const replace = (s: Schedule) => setSchedules((cur) => (cur ?? []).map((x) => (x.id === s.id ? s : x)));
  const remove = (id: string) => setSchedules((cur) => (cur ?? []).filter((x) => x.id !== id));

  const blocker = !props.planner ? "Choose a model first." : !workspaceId ? "Choose a folder first." : days.length === 0 ? "Pick at least one day." : goal.trim().length < 3 ? "Describe the task." : null;

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="schedules-title" style={{ inlineSize: "min(720px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="schedules-title">Scheduled tasks</h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>
                A task that starts on its own, for example sorting your inbox every weekday morning. It runs while Clockwork is running, also
                with the window closed. A run missed while the PC was off starts when Clockwork does, if that was within 12 hours.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>

          <form className="panel__body" onSubmit={(e) => void save(e)} style={{ display: "grid", gap: "var(--s-3)" }}>
            <div className="field">
              <label htmlFor="schedule-goal">Task</label>
              <textarea id="schedule-goal" data-autofocus rows={2} value={goal} maxLength={4000} onChange={(e) => setGoal(e.target.value)} placeholder="e.g. Sort my unread email and draft replies to the ones that need an answer" />
            </div>
            <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap", alignItems: "center" }}>
              <label className="field" style={{ margin: 0 }}>
                <span>Time</span>
                <input type="time" value={time} required onChange={(e) => setTime(e.target.value)} />
              </label>
              <div role="group" aria-label="Days" className="mode-switch">
                {WEEK.map((d) => (
                  <button key={d.day} type="button" aria-pressed={days.includes(d.day)} onClick={() => toggleDay(d.day)} title={d.name}>
                    {d.short}
                  </button>
                ))}
              </div>
              <span style={{ display: "flex", gap: "var(--s-1)" }}>
                {DAY_PRESETS.map((p) => (
                  <button key={p.label} type="button" className="btn btn--quiet" onClick={() => setDays(p.days)}>
                    {p.label}
                  </button>
                ))}
              </span>
            </div>
            <FolderPicker {...props.folders} />
            <label className="toggle">
              <input type="checkbox" checked={webResearch} onChange={(e) => setWebResearch(e.target.checked)} />
              Allow web research (asks before each search)
            </label>
            <label className="toggle">
              <input type="checkbox" checked={startWithoutAsking} onChange={(e) => setStartWithoutAsking(e.target.checked)} />
              Start the plan without asking me. Nothing changes without my OK: label changes and drafts are
              kept for me to review afterwards, and other changes and web calls wait for me.
            </label>
            {props.planner ? <p style={hint}>Runs with {props.planner.model}. If it needs your OK, you'll see a flag at the top of the window.</p> : <NeedsModel onGetModel={props.onGetModel} />}
            <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap", alignItems: "center" }}>
              <button type="submit" className="btn btn--primary" disabled={saving || blocker !== null} title={blocker ?? undefined}>
                {saving ? "Saving…" : "Save schedule"}
              </button>
              {blocker ? <span style={hint}>{blocker}</span> : null}
            </div>
          </form>

          <div className="panel__body">
            <BackgroundSettings />
          </div>

          <div className="panel__body" style={{ display: "grid", gap: "var(--s-2)" }}>
            <h3 style={{ margin: 0, fontSize: "var(--fs-small)" }}>Your schedules</h3>
            {schedules === null ? (
              <p style={hint}>Loading…</p>
            ) : schedules.length === 0 ? (
              <p style={hint}>None yet. For example: “Sort my unread email” every weekday at 08:00.</p>
            ) : (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }}>
                {schedules.map((s) => (
                  <ScheduleRow
                    key={s.id}
                    schedule={s}
                    workspaceName={workspaces.find((w) => w.id === s.workspaceId)?.name ?? "a removed folder"}
                    onChanged={replace}
                    onRemoved={() => remove(s.id)}
                    onOpenRun={props.onOpenRun}
                    onError={setError}
                  />
                ))}
              </ul>
            )}
          </div>
          {error ? (
            <p role="alert" className="panel__body" style={{ ...hint, color: "var(--danger)" }}>
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}

function ScheduleRow({
  schedule: s,
  workspaceName,
  onChanged,
  onRemoved,
  onOpenRun,
  onError,
}: {
  readonly schedule: Schedule;
  readonly workspaceName: string;
  readonly onChanged: (s: Schedule) => void;
  readonly onRemoved: () => void;
  readonly onOpenRun: (taskId: string) => void;
  readonly onError: (message: string | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const { armed, arm, disarm, confirmable } = useArmed();
  const removeArmed = armed !== null;
  const onRemove = () => {
    if (!confirmable("remove")) return arm("remove");
    disarm();
    void act(async () => {
      await api.deleteSchedule(s.id);
      onRemoved();
    }, "Couldn't remove it.");
  };
  const act = async (fn: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    onError(null);
    try {
      await fn();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : failure);
    } finally {
      setBusy(false);
    }
  };
  const next = s.enabled ? nextOccurrence(s, new Date()) : null;
  return (
    <li style={{ border: "1px solid var(--hairline)", borderRadius: "var(--r-sm)", padding: "var(--s-2) var(--s-3)", display: "grid", gap: "var(--s-1)" }}>
      <div style={{ overflowWrap: "anywhere" }}>{s.goal}</div>
      <div style={hint}>
        {describeSchedule(s)} · {workspaceName} · {s.model}
        {s.startWithoutAsking ? " · starts without asking" : " · waits for plan approval"}
      </div>
      <div style={hint}>{nextRunLabel(s.enabled, next, new Date())}</div>
      {s.lastSkip ? <div style={{ ...hint, color: "var(--warn)" }}>Last time it didn't start: {s.lastSkip}</div> : null}
      {s.enabled && (s.unopened ?? 0) >= UNOPENED_BEFORE_ASKING ? <div style={hint}>You haven't opened its last {s.unopened} results. Do you still want it? You can pause it below.</div> : null}
      <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
        <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => onOpenRun((await api.runScheduleNow(s.id)).task.id), "Couldn't start it.")}>
          Run now
        </button>
        {s.lastTaskId ? (
          <button type="button" className="btn btn--quiet" onClick={() => onOpenRun(s.lastTaskId!)}>
            Open last run
          </button>
        ) : null}
        <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => void act(async () => onChanged((await api.updateSchedule(s.id, { enabled: !s.enabled })).schedule), "Couldn't change it.")}>
          {s.enabled ? "Pause" : "Resume"}
        </button>
        <button type="button" className={removeArmed ? "btn btn--danger" : "btn btn--quiet"} disabled={busy} onClick={onRemove}>
          <TwoStepLabel armed={removeArmed} idle="Remove" confirm="Confirm remove" />
        </button>
      </div>
    </li>
  );
}
