import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import type {
  CalibrationStats,
  Certificate,
  GoldenCase,
  GoldenCaseResult,
  GoldenRun,
  GoldenRunDiff,
  HorologistCandidate,
  ProfileOverride,
  PromptRole,
  ProviderId,
} from "@co/core";
import { ApiError, api, streamGoldenRun, streamHorologist } from "../api/client.ts";
import {
  EMPTY_DRAFT,
  ROLE_LABELS,
  SOURCE_LABELS,
  buildChatCase,
  candidateVerdict,
  certificateView,
  diffTitles,
  horologistEstimateMs,
  modelKey,
  percent,
  regulatorDial,
  summarizeAssertions,
  type AssertionDraft,
  type Tone,
} from "../lib/bench-view.ts";
import { modKey } from "../lib/format.ts";
import { useDelayedFlag, useModalDialog } from "../lib/hooks.ts";
import { formatDuration } from "../lib/receipt-timings.ts";
import { AssertionFields } from "./AssertionFields.tsx";

type ModelRef = { readonly provider: ProviderId; readonly model: string };

interface Props {
  readonly open: boolean;
  /** Installed chat models, as the model picker lists them. */
  readonly models: readonly ModelRef[];
  readonly selection: ModelRef | null;
  /** A run finished: the picker's certificate badges should refresh. */
  readonly onCertificatesChanged: () => void;
  readonly onClose: () => void;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const formatDate = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? dateFmt.format(t) : "an unknown date";
};

const TONE_CLASS: Readonly<Record<Tone, string>> = { ok: "pill pill--ok", warn: "pill pill--warn", danger: "pill bench-pill--danger", muted: "pill" };

const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);

/** One async list with its own loading and error state, so one failing section never blanks the others. */
function useRemote<T>(open: boolean, load: () => Promise<T>, fallbackError: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await load());
      setError(null);
    } catch (err) {
      setError(errorText(err, fallbackError)); // stale data stays on screen
    } finally {
      setLoading(false);
    }
  }, [load, fallbackError]);
  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);
  return { data, setData, error, loading, reload };
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="turn__error" role="alert">
      <p>{message}</p>
      <button type="button" className="btn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

function Loading({ show, label }: { show: boolean; label: string }) {
  const visible = useDelayedFlag(show);
  return visible ? (
    <p className="panel-card__meta" role="status" aria-busy="true">
      {label}
    </p>
  ) : null;
}

/** Two-step remove: the first press arms the button for 4 s, the second removes. */
function useArmed() {
  const [armed, setArmed] = useState<string | null>(null);
  const arm = (id: string) => {
    if (armed === id) return true;
    setArmed(id);
    window.setTimeout(() => setArmed((a) => (a === id ? null : a)), 4_000);
    return false;
  };
  return { armed, arm, disarm: () => setArmed(null) };
}

const loadCases = () => api.goldenCases().then((r) => r.cases);
const loadCertificates = () => api.certificates().then((r) => r.certificates);
const loadRegulator = () => api.regulator().then((r) => r.models);
const loadOverrides = () => api.profiles().then((r) => r.overrides);

export function RegulatorBenchSheet({ open, models, selection, onCertificatesChanged, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const cases = useRemote(open, loadCases, "Couldn't load your test questions.");
  const certificates = useRemote(open, loadCertificates, "Couldn't load which models passed.");
  const regulator = useRemote(open, loadRegulator, "Couldn't load the confidence data.");
  const overrides = useRemote(open, loadOverrides, "Couldn't load the saved adjustments.");
  const runRef = useRef<HTMLElement>(null);

  // The run picker, shared with the certificates' Re-run buttons.
  const [runModel, setRunModel] = useState<string>("");
  const runTarget = models.find((m) => modelKey(m) === runModel) ?? (selection && models.find((m) => modelKey(m) === modelKey(selection))) ?? models[0] ?? null;

  const run = useGoldenRun(() => {
    void certificates.reload();
    void regulator.reload();
    onCertificatesChanged();
  });

  const startRun = (target: ModelRef) => {
    setRunModel(modelKey(target));
    runRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    void run.start(target);
  };

  return (
    // Rendered while closed too: a golden run or tuning session can take many minutes and keeps going if the sheet is closed.
    <dialog ref={ref} className="sheet sheet--wide" aria-labelledby="bench-title">
        <>
          <header className="sheet__head">
            <div>
              <h2 id="bench-title" className="sheet__title">
                My test questions
              </h2>
              <p className="panel-card__meta" style={{ margin: "var(--s-1) 0 0" }}>
                Your own test questions, graded by fixed checks rather than by another model. Run them after changing a model, engine or setting to see what got better or worse.
              </p>
            </div>
            <button type="button" className="btn btn--quiet icon-btn" aria-label="Close" title={`Close (${modKey}+Shift+G)`} onClick={onClose}>
              ✕
            </button>
          </header>
          <div className="sheet__body bench">
            <GoldenSetSection remote={cases} />
            <RunSection
              sectionRef={runRef}
              models={models}
              target={runTarget}
              onPick={setRunModel}
              cases={cases.data ?? []}
              run={run}
            />
            <CertificatesSection remote={certificates} models={models} running={run.running} onRun={startRun} />
            <RegulatorSection remote={regulator} />
            <HorologistSection models={models} defaultModel={runTarget} cases={cases.data} overrides={overrides} />
          </div>
        </>
    </dialog>
  );
}

// ---------- a. golden set ----------

type Remote<T> = ReturnType<typeof useRemote<T>>;

function GoldenSetSection({ remote }: { remote: Remote<GoldenCase[]> }) {
  const { armed, arm, disarm } = useArmed();
  const [removeError, setRemoveError] = useState<string | null>(null);
  const list = remote.data;

  const remove = async (c: GoldenCase) => {
    if (!arm(c.id)) return;
    disarm();
    setRemoveError(null);
    try {
      await api.deleteGoldenCase(c.id);
      remote.setData((prev) => (prev ?? []).filter((x) => x.id !== c.id));
    } catch (err) {
      setRemoveError(errorText(err, "Couldn't delete that question."));
    }
  };

  return (
    <section className="panel-card" aria-labelledby="bench-cases-title">
      <div className="bench-section__head">
        <h3 id="bench-cases-title">Your test questions</h3>
        {list ? <span className="panel-card__meta num">{list.length} question{list.length === 1 ? "" : "s"}</span> : null}
      </div>
      {remote.error ? <LoadError message={remote.error} onRetry={() => void remote.reload()} /> : null}
      {removeError ? (
        <p className="field__error" role="alert">
          {removeError}
        </p>
      ) : null}
      {list === null && !remote.error ? <Loading show={remote.loading} label="Loading your test questions…" /> : null}
      {list && list.length === 0 ? (
        <p className="panel-card__meta">No test questions yet. Add one below, or use “Save as a test question” under an answer in a chat.</p>
      ) : null}
      {list && list.length > 0 ? (
        <ul className="bench-list">
          {list.map((c) => (
            <li key={c.id} className="bench-row">
              <div className="bench-row__main">
                <strong className="bench-row__title">{c.title}</strong>
                <span className="bench-row__meta">
                  <span className="pill">{ROLE_LABELS[c.role]}</span> <span className="pill">{SOURCE_LABELS[c.source]}</span>
                </span>
                <span className="bench-row__detail">Passes when it {summarizeAssertions(c.assertions)}</span>
              </div>
              <button
                type="button"
                className={armed === c.id ? "btn btn--danger" : "btn btn--quiet"}
                aria-label={armed === c.id ? `Confirm deleting ${c.title}` : `Delete ${c.title}`}
                onClick={() => void remove(c)}
              >
                {armed === c.id ? "Confirm delete" : "Delete"}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <AddCaseForm onAdded={(c) => remote.setData((prev) => [...(prev ?? []), c])} />
    </section>
  );
}

function AddCaseForm({ onAdded }: { onAdded: (c: GoldenCase) => void }) {
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [drafts, setDrafts] = useState<AssertionDraft[]>([EMPTY_DRAFT]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const built = buildChatCase({ title, prompt, drafts, source: "user" });
    if (!built.ok) return setError(built.error);
    setSaving(true);
    setError(null);
    try {
      const res = await api.createGoldenCase(built.body);
      onAdded(res.case);
      setAdded(res.case.title);
      setTitle("");
      setPrompt("");
      setDrafts([EMPTY_DRAFT]);
    } catch (err) {
      setError(errorText(err, "Couldn't add the question. Try again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <details className="bench-add">
      <summary>Add a question</summary>
      <form
        className="bench-form"
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void submit(e);
        }}
      >
        <div className="field">
          <label htmlFor="case-prompt">Message sent to the model</label>
          <textarea
            id="case-prompt"
            rows={3}
            value={prompt}
            maxLength={20_000}
            placeholder="What is 17 × 49?"
            onChange={(e) => (setPrompt(e.target.value), setAdded(null))}
          />
        </div>
        <div className="field">
          <label htmlFor="case-title">Name (optional)</label>
          <input id="case-title" value={title} maxLength={200} placeholder="Taken from the message if left empty" onChange={(e) => setTitle(e.target.value)} />
        </div>
        <AssertionFields idPrefix="case-check" drafts={drafts} onChange={setDrafts} />
        {error ? (
          <p className="field__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="bench-form__actions">
          {added ? (
            <span className="panel-card__meta" role="status">
              Added “{added}”.
            </span>
          ) : null}
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? "Adding…" : "Add question"}
          </button>
        </div>
      </form>
    </details>
  );
}

// ---------- b. run ----------

interface RunState {
  readonly running: boolean;
  readonly model: ModelRef | null;
  readonly total: number;
  readonly results: readonly GoldenCaseResult[];
  readonly done: { run: GoldenRun; diff: GoldenRunDiff; certificate: Certificate } | null;
  readonly error: string | null;
}

const IDLE: RunState = { running: false, model: null, total: 0, results: [], done: null, error: null };

function useGoldenRun(onFinished: () => void) {
  const [state, setState] = useState<RunState>(IDLE);
  const abortRef = useRef<AbortController | null>(null);
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;
  useEffect(() => () => abortRef.current?.abort(), []);

  const start = async (model: ModelRef) => {
    if (abortRef.current) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setState({ ...IDLE, running: true, model });
    try {
      await streamGoldenRun(
        { provider: model.provider, model: model.model },
        (ev) => {
          if (ev.type === "started") setState((s) => ({ ...s, total: ev.total }));
          else if (ev.type === "case_done") setState((s) => ({ ...s, results: [...s.results, ev.result] }));
          else if (ev.type === "done") {
            setState((s) => ({ ...s, done: { run: ev.run, diff: ev.diff, certificate: ev.certificate } }));
            finishedRef.current();
          } else setState((s) => ({ ...s, error: ev.message }));
        },
        ac.signal,
      );
    } catch (err) {
      if (!ac.signal.aborted) setState((s) => ({ ...s, error: errorText(err, "The run didn't finish.") }));
    } finally {
      abortRef.current = null;
      setState((s) => ({ ...s, running: false }));
    }
  };

  const stop = () => abortRef.current?.abort();
  return { ...state, start, stop };
}

function RunSection({
  sectionRef,
  models,
  target,
  onPick,
  cases,
  run,
}: {
  sectionRef: RefObject<HTMLElement | null>;
  models: readonly ModelRef[];
  target: ModelRef | null;
  onPick: (key: string) => void;
  cases: readonly GoldenCase[];
  run: ReturnType<typeof useGoldenRun>;
}) {
  const titleOf = useMemo(() => new Map(cases.map((c) => [c.id, c.title])), [cases]);
  const failures = run.results.filter((r) => !r.passed);
  const diff = run.done ? diffTitles(run.done.diff, cases) : null;
  const cert = run.done ? certificateView(run.done.certificate, formatDate) : null;

  return (
    <section className="panel-card" aria-labelledby="bench-run-title" ref={sectionRef}>
      <div className="bench-section__head">
        <h3 id="bench-run-title">Run your tests</h3>
      </div>
      {models.length === 0 ? (
        <p className="panel-card__meta">No chat models are installed yet. Download one in Models &amp; engines, then come back to test it.</p>
      ) : (
        <div className="bench-controls">
          <label className="sr-only" htmlFor="bench-run-model">
            Model to test
          </label>
          <select id="bench-run-model" value={target ? modelKey(target) : ""} disabled={run.running} onChange={(e) => onPick(e.target.value)}>
            {models.map((m) => (
              <option key={modelKey(m)} value={modelKey(m)}>
                {m.model} ({m.provider})
              </option>
            ))}
          </select>
          {run.running ? (
            <button type="button" className="btn" onClick={run.stop}>
              Stop
            </button>
          ) : (
            <button type="button" className="btn btn--primary" disabled={!target || cases.length === 0} onClick={() => target && void run.start(target)}>
              {cases.length === 0 ? "Add a question first" : `Run ${cases.length} question${cases.length === 1 ? "" : "s"}`}
            </button>
          )}
        </div>
      )}

      {run.error ? (
        <div className="turn__error" role="alert">
          <p>{run.error}</p>
        </div>
      ) : null}

      {run.running || run.results.length > 0 ? (
        <div className="bench-progress" role="status">
          <span className="num">
            {run.running ? `Checking ${run.model?.model ?? "the model"}: ` : ""}
            {run.results.length} of {run.total || "…"} done · {run.results.filter((r) => r.passed).length} passed
          </span>
          <progress max={Math.max(1, run.total)} value={run.results.length} aria-label="Questions done" />
        </div>
      ) : null}

      {run.done && diff && cert ? (
        <div className="bench-summary">
          <div className="lab-stat">
            <span className="lab-stat__label">Passed</span>
            <span className="lab-stat__value num">
              {run.done.run.passed}/{run.done.run.total} <small>({run.done.run.total ? percent(run.done.run.passed / run.done.run.total) : "—"})</small>
            </span>
            <span className="lab-stat__meta">
              <span className={TONE_CLASS[cert.tone]}>{cert.label}</span> · sampling profile <code>{run.done.run.profile}</code>
            </span>
          </div>
          <div className="bench-diff">
            {diff.hasPrevious ? (
              diff.fixed.length + diff.regressed.length + diff.added.length === 0 ? (
                <p className="panel-card__meta">Same results as the previous run of this model.</p>
              ) : (
                <>
                  <DiffList label="Fixed" tone="ok" items={diff.fixed} />
                  <DiffList label="Regressed" tone="danger" items={diff.regressed} />
                  <DiffList label="New" tone="muted" items={diff.added} />
                </>
              )
            ) : (
              <p className="panel-card__meta">First run of this model, so there is nothing to compare with yet.</p>
            )}
          </div>
        </div>
      ) : null}

      {failures.length > 0 ? (
        <div className="bench-failures">
          <h4>Failed questions</h4>
          <ul className="bench-list">
            {failures.map((r) => (
              <li key={r.caseId} className="bench-row bench-row--fail">
                <div className="bench-row__main">
                  <strong className="bench-row__title">✕ {titleOf.get(r.caseId) ?? "A question deleted since"}</strong>
                  {r.failures.map((f, i) => (
                    <span key={i} className="bench-row__detail">
                      {f}
                    </span>
                  ))}
                  {r.answerPreview ? (
                    <details>
                      <summary className="bench-row__detail">What the model answered</summary>
                      <pre className="receipt__code">{r.answerPreview}</pre>
                    </details>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : run.done && run.done.run.total > 0 ? (
        <p className="panel-card__meta">Every question passed.</p>
      ) : null}
    </section>
  );
}

function DiffList({ label, tone, items }: { label: string; tone: Tone; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="bench-diff__group">
      <span className={TONE_CLASS[tone]}>
        {label} ({items.length})
      </span>
      <ul>
        {items.map((t, i) => (
          <li key={i}>{t}</li>
        ))}
      </ul>
    </div>
  );
}

// ---------- c. certificates ----------

function CertificatesSection({
  remote,
  models,
  running,
  onRun,
}: {
  remote: Remote<Certificate[]>;
  models: readonly ModelRef[];
  running: boolean;
  onRun: (m: ModelRef) => void;
}) {
  // Installed models first (tested or not), then models that were tested but are no longer installed.
  const rows = useMemo(() => {
    const byKey = new Map((remote.data ?? []).map((c) => [modelKey(c), c]));
    const installed = new Set(models.map(modelKey));
    return [
      ...models.map((m) => ({ ref: m, cert: byKey.get(modelKey(m)) ?? null, installed: true })),
      ...(remote.data ?? []).filter((c) => !installed.has(modelKey(c))).map((c) => ({ ref: { provider: c.provider, model: c.model }, cert: c, installed: false })),
    ];
  }, [remote.data, models]);

  return (
    <section className="panel-card" aria-labelledby="bench-cert-title">
      <div className="bench-section__head">
        <h3 id="bench-cert-title">Which models passed</h3>
        <span className="panel-card__meta">A model passes when it gets at least 80% of your questions right with the current engine and settings.</span>
      </div>
      {remote.error ? <LoadError message={remote.error} onRetry={() => void remote.reload()} /> : null}
      {remote.data === null && !remote.error ? <Loading show={remote.loading} label="Loading results…" /> : null}
      {remote.data !== null && rows.length === 0 ? <p className="panel-card__meta">No models to test yet. Download one first.</p> : null}
      {remote.data !== null && rows.length > 0 ? (
        <ul className="bench-list">
          {rows.map(({ ref: m, cert, installed }) => {
            const v = certificateView(cert, formatDate);
            return (
              <li key={modelKey(m)} className="bench-row">
                <div className="bench-row__main">
                  <strong className="bench-row__title">
                    {m.model} <span className="bench-row__provider">{m.provider}</span>
                  </strong>
                  <span className="bench-row__meta">
                    <span className={TONE_CLASS[v.tone]}>{v.label}</span> <span className="bench-row__detail">{v.detail}</span>
                  </span>
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={running || !installed}
                  title={installed ? undefined : "This model is no longer installed."}
                  onClick={() => onRun(m)}
                >
                  {cert && cert.status !== "none" ? "Re-run" : "Run"}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

// ---------- d. regulator ----------

function RegulatorSection({ remote }: { remote: Remote<CalibrationStats[]> }) {
  const list = remote.data;
  return (
    <section className="panel-card" aria-labelledby="bench-reg-title">
      <div className="bench-section__head">
        <h3 id="bench-reg-title">Does it know when it's wrong?</h3>
        <span className="panel-card__meta">How sure each model says it is, next to how often its answers actually pass.</span>
      </div>
      {remote.error ? <LoadError message={remote.error} onRetry={() => void remote.reload()} /> : null}
      {list === null && !remote.error ? <Loading show={remote.loading} label="Loading confidence data…" /> : null}
      {list && list.length === 0 ? (
        <p className="panel-card__meta">No confidence data yet. Each test run records how sure the model was next to whether it passed.</p>
      ) : null}
      {list && list.length > 0 ? (
        <ul className="bench-list">
          {list.map((s) => {
            const d = regulatorDial(s);
            return (
              <li key={modelKey(s)} className="bench-row bench-row--stack">
                <div className="bench-row__main">
                  <strong className="bench-row__title">
                    {s.model} <span className="bench-row__provider">{s.provider}</span>
                  </strong>
                  <span className="bench-row__meta">
                    <span className={TONE_CLASS[d.tone]}>{d.calibration}</span> <span className="bench-row__detail num">{d.samples}</span>
                  </span>
                </div>
                <div className="bench-dial" role="img" aria-label={`Stated confidence ${d.confidencePct}%, actual pass rate ${d.passPct}%`}>
                  <span>Says it's sure</span>
                  <span className="bench-dial__track">
                    <span className="bench-dial__fill bench-dial__fill--stated" style={{ inlineSize: `${d.confidencePct}%` }} />
                  </span>
                  <span className="num">{d.confidencePct}%</span>
                  <span>Actually passes</span>
                  <span className="bench-dial__track">
                    <span className="bench-dial__fill" style={{ inlineSize: `${d.passPct}%` }} />
                  </span>
                  <span className="num">{d.passPct}%</span>
                </div>
                <span className="bench-row__detail">{d.threshold}</span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

// ---------- e. horologist ----------

const TUNABLE_ROLES: readonly { role: PromptRole; label: string; caseRole: GoldenCase["role"] | null; hint: string }[] = [
  { role: "planner", label: "Planning a task", caseRole: "planner", hint: "The instructions that turn a task into steps." },
  { role: "report", label: "Step report", caseRole: "report", hint: "The instructions that sum up what a step did." },
  { role: "worker", label: "Doing a step", caseRole: null, hint: "There are no test questions for this yet, so there is nothing to measure it against." },
];

const BUCKET_LABELS: Readonly<Record<string, string>> = {
  schema_invalid: "wrong format",
  wrong_tool: "wrong tool",
  assertion_failed: "failed a check",
  error: "errors",
};

interface HoroState {
  readonly running: boolean;
  /** The model this result belongs to, so Accept saves to it even if the picker changed since. */
  readonly model: ModelRef | null;
  readonly estimateMs: number | null;
  readonly baseline: { passRate: number; buckets: Record<string, number> } | null;
  readonly candidates: readonly HorologistCandidate[];
  readonly finished: boolean;
  /** The change that also won on the cases kept aside; only this one can be accepted. */
  readonly best: HorologistCandidate | null;
  readonly confirm: { readonly ok: boolean; readonly wins: number; readonly losses: number; readonly cases: number } | "running" | null;
  readonly error: string | null;
}
const HORO_IDLE: HoroState = { running: false, model: null, estimateMs: null, baseline: null, candidates: [], finished: false, best: null, confirm: null, error: null };

function clampInt(text: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function HorologistSection({
  models,
  defaultModel,
  cases,
  overrides,
}: {
  models: readonly ModelRef[];
  defaultModel: ModelRef | null;
  cases: readonly GoldenCase[] | null;
  overrides: Remote<ProfileOverride[]>;
}) {
  const [modelPick, setModelPick] = useState("");
  const target = models.find((m) => modelKey(m) === modelPick) ?? defaultModel;
  const [role, setRole] = useState<PromptRole>("planner");
  const [budget, setBudget] = useState("6");
  const [repeats, setRepeats] = useState("3");
  const [state, setState] = useState<HoroState>(HORO_IDLE);
  const [accepted, setAccepted] = useState<ReadonlySet<number>>(new Set());
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const { armed, arm, disarm } = useArmed();
  const [removeError, setRemoveError] = useState<string | null>(null);

  const roleInfo = TUNABLE_ROLES.find((r) => r.role === role) ?? TUNABLE_ROLES[0]!;
  const caseCount = roleInfo.caseRole && cases ? cases.filter((c) => c.role === roleInfo.caseRole).length : 0;
  const budgetN = clampInt(budget, 1, 12, 6);
  const repeatsN = clampInt(repeats, 1, 5, 3);
  const estimate = horologistEstimateMs(caseCount, repeatsN, budgetN);
  const runModel = state.running ? null : target;

  const start = async () => {
    if (!runModel || abortRef.current || caseCount === 0) return;
    const ac = new AbortController();
    abortRef.current = ac;
    const ref = runModel;
    setState({ ...HORO_IDLE, running: true, model: ref });
    setAccepted(new Set());
    setAcceptError(null);
    try {
      await streamHorologist(
        { provider: ref.provider, model: ref.model, role, budget: budgetN, repeats: repeatsN },
        (ev) => {
          if (ev.type === "started") setState((s) => ({ ...s, estimateMs: ev.estimateMs }));
          else if (ev.type === "baseline") setState((s) => ({ ...s, baseline: { passRate: ev.passRate, buckets: ev.buckets } }));
          else if (ev.type === "candidate") setState((s) => ({ ...s, candidates: [...s.candidates, ev.candidate] }));
          else if (ev.type === "confirming") setState((s) => ({ ...s, confirm: "running" }));
          else if (ev.type === "confirmed") setState((s) => ({ ...s, confirm: { ok: ev.ok, wins: ev.wins, losses: ev.losses, cases: ev.cases } }));
          else if (ev.type === "done") setState((s) => ({ ...s, finished: true, best: ev.best }));
          else setState((s) => ({ ...s, error: ev.message }));
        },
        ac.signal,
      );
    } catch (err) {
      if (!ac.signal.aborted) setState((s) => ({ ...s, error: errorText(err, "Tuning didn't finish.") }));
    } finally {
      abortRef.current = null;
      setState((s) => ({ ...s, running: false }));
    }
  };

  const accept = async (index: number, c: HorologistCandidate) => {
    const model = state.model;
    if (!model) return;
    setAcceptError(null);
    try {
      const res = await api.acceptProposal(model.model, c.proposal);
      setAccepted((prev) => new Set(prev).add(index));
      overrides.setData((prev) => [...(prev ?? []).filter((o) => o.model !== res.override.model), res.override]);
    } catch (err) {
      setAcceptError(errorText(err, "Couldn't save that adjustment."));
    }
  };

  const removeOverride = async (o: ProfileOverride) => {
    if (!arm(o.model)) return;
    disarm();
    setRemoveError(null);
    try {
      await api.removeProfileOverride(o.model);
      overrides.setData((prev) => (prev ?? []).filter((x) => x.model !== o.model));
    } catch (err) {
      setRemoveError(errorText(err, "Couldn't remove those adjustments."));
    }
  };

  const allPassed = state.finished && state.baseline?.passRate === 1 && state.candidates.length === 0;
  const isBest = (c: HorologistCandidate) => state.best !== null && c.proposal.instructions === state.best.proposal.instructions;

  return (
    <section className="panel-card" aria-labelledby="bench-horo-title">
      <div className="bench-section__head">
        <h3 id="bench-horo-title">Tune a model's instructions</h3>
        <span className="panel-card__meta">
          Tries small changes to the instructions a model gets for tasks, runs your matching questions again, and keeps only changes that beat the original by more than chance.
        </span>
      </div>

      {models.length === 0 ? (
        <p className="panel-card__meta">No chat models are installed yet.</p>
      ) : (
        <form
          className="bench-form"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <div className="bench-controls">
            <label className="sr-only" htmlFor="horo-model">
              Model to tune
            </label>
            <select id="horo-model" value={target ? modelKey(target) : ""} disabled={state.running} onChange={(e) => setModelPick(e.target.value)}>
              {models.map((m) => (
                <option key={modelKey(m)} value={modelKey(m)}>
                  {m.model} ({m.provider})
                </option>
              ))}
            </select>
            <div className="mode-switch" role="group" aria-label="Instructions to tune">
              {TUNABLE_ROLES.map((r) => (
                <button key={r.role} type="button" aria-pressed={role === r.role} disabled={state.running} title={r.hint} onClick={() => setRole(r.role)}>
                  {r.label}
                </button>
              ))}
            </div>
          </div>
          <div className="bench-controls">
            <label className="bench-num">
              Changes to try
              <input type="number" min={1} max={12} value={budget} disabled={state.running} onChange={(e) => setBudget(e.target.value)} />
            </label>
            <label className="bench-num" title="Each question runs this many times per version, so a lucky answer doesn't count as a gain.">
              Repeats
              <input type="number" min={1} max={5} value={repeats} disabled={state.running} onChange={(e) => setRepeats(e.target.value)} />
            </label>
          </div>
          {roleInfo.caseRole === null ? (
            <p className="panel-card__meta">{roleInfo.hint}</p>
          ) : cases === null ? null : caseCount === 0 ? (
            <p className="panel-card__meta">
              There are no {ROLE_LABELS[roleInfo.caseRole].toLowerCase()} cases yet, so there is nothing to measure against.
              {roleInfo.caseRole === "planner" ? " Save a finished task as a test question first." : ""}
            </p>
          ) : (
            <p className="panel-card__meta num">
              {caseCount} case{caseCount === 1 ? "" : "s"} × {repeatsN} repeat{repeatsN === 1 ? "" : "s"} × {budgetN + 1} versions (original + {budgetN}): roughly{" "}
              <strong>{formatDuration(estimate)}</strong>. The model is busy for the whole time.
            </p>
          )}
          <div className="bench-form__actions">
            {state.running ? (
              <button type="button" className="btn" onClick={() => abortRef.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" className="btn btn--primary" disabled={!target || caseCount === 0}>
                Start tuning
              </button>
            )}
          </div>
        </form>
      )}

      {state.error ? (
        <div className="turn__error" role="alert">
          <p>{state.error}</p>
        </div>
      ) : null}

      {state.running && !state.baseline ? (
        <p className="panel-card__meta" role="status">
          Measuring the current prompt first{state.estimateMs !== null ? ` · about ${formatDuration(state.estimateMs)} in total` : ""}…
        </p>
      ) : null}

      {state.baseline ? (
        <div className="bench-horo" role="status">
          <p className="panel-card__meta num">
            Current prompt passes <strong>{percent(state.baseline.passRate)}</strong>
            {Object.entries(state.baseline.buckets).filter(([k, n]) => k !== "pass" && n > 0).length
              ? ` · misses: ${Object.entries(state.baseline.buckets)
                  .filter(([k, n]) => k !== "pass" && n > 0)
                  .map(([k, n]) => `${n} ${BUCKET_LABELS[k] ?? k.replaceAll("_", " ")}`)
                  .join(", ")}`
              : ""}
            {state.running ? " · trying changes…" : ""}
          </p>
          {state.candidates.length > 0 ? (
            <ol className="bench-list">
              {state.candidates.map((c, i) => {
                const v = candidateVerdict(c);
                return (
                  <li key={i} className="bench-row bench-row--stack">
                    <div className="bench-row__main">
                      <strong className="bench-row__title num">
                        Change {i + 1}: {percent(c.baselinePassRate)} → {percent(c.candidatePassRate)}
                      </strong>
                      <span className="bench-row__meta">
                        <span className={TONE_CLASS[v.tone]}>{v.label}</span>{" "}
                        <span className="bench-row__detail num">
                          better on {c.wins}, worse on {c.losses}
                        </span>
                      </span>
                      <span className="bench-row__detail">{c.proposal.rationale}</span>
                      <details>
                        <summary className="bench-row__detail">Added instructions</summary>
                        <pre className="receipt__code">{c.proposal.instructions || "(none)"}</pre>
                      </details>
                    </div>
                    {v.acceptable && isBest(c) ? (
                      <button type="button" className="btn btn--primary" disabled={accepted.has(i)} onClick={() => void accept(i, c)}>
                        {accepted.has(i) ? "Saved" : "Accept"}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : null}
          {allPassed ? <p className="panel-card__meta">Every question already passes with the current instructions, so there is nothing to improve.</p> : null}
          {state.confirm === "running" ? <p className="panel-card__meta">Checking the best change on questions it hasn't been tried on…</p> : null}
          {state.confirm !== null && state.confirm !== "running" ? (
            <p className="panel-card__meta num">
              On {state.confirm.cases} cases kept aside, the best change was better on {state.confirm.wins} and worse on {state.confirm.losses}:{" "}
              {state.confirm.ok ? "the gain holds." : "the gain didn't hold, so it was probably luck."}
            </p>
          ) : null}
          {state.finished && !allPassed && state.best === null && state.confirm === null ? (
            <p className="panel-card__meta">No change beat the current prompt by more than chance. Nothing was saved.</p>
          ) : null}
          {acceptError ? (
            <p className="field__error" role="alert">
              {acceptError}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="bench-saved">
        <h4>Saved adjustments</h4>
        {overrides.error ? <LoadError message={overrides.error} onRetry={() => void overrides.reload()} /> : null}
        {removeError ? (
          <p className="field__error" role="alert">
            {removeError}
          </p>
        ) : null}
        {overrides.data === null && !overrides.error ? <Loading show={overrides.loading} label="Loading saved adjustments…" /> : null}
        {overrides.data && overrides.data.length === 0 ? (
          <p className="panel-card__meta">None. Every model uses its family's published settings and the app's standard prompts.</p>
        ) : null}
        {overrides.data && overrides.data.length > 0 ? (
          <ul className="bench-list">
            {overrides.data.map((o) => (
              <li key={o.model} className="bench-row">
                <div className="bench-row__main">
                  <strong className="bench-row__title">{o.model}</strong>
                  <span className="bench-row__detail num">
                    Revision {o.revision} · saved {formatDate(o.updatedAt)}
                    {o.instructions ? ` · extra instructions for ${Object.keys(o.instructions).join(", ")}` : ""}
                  </span>
                  {o.note ? <span className="bench-row__detail">{o.note}</span> : null}
                </div>
                <button
                  type="button"
                  className={armed === o.model ? "btn btn--danger" : "btn btn--quiet"}
                  aria-label={armed === o.model ? `Confirm removing adjustments for ${o.model}` : `Remove adjustments for ${o.model}`}
                  onClick={() => void removeOverride(o)}
                >
                  {armed === o.model ? "Confirm remove" : "Remove"}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
