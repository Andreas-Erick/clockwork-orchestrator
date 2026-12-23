import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { WRITING_TASK_LABELS, type BlindPair, type PreferenceReveal, type ProviderId, type Skill, type WritingAnswer, type WritingCase, type WritingSummary, type WritingTask } from "@co/core";
import { ApiError, api, streamWritingRun } from "../api/client.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { VersionCompare } from "./VersionCompare.tsx";
import { TwoStepLabel } from "./TwoStepLabel.tsx";
import { formatDuration } from "../lib/receipt-timings.ts";
import { outcomeLine } from "../lib/lab-view.ts";
import { EMPTY_CASE_DRAFT, caseBodyFromDraft, draftFromCase, judgeTrust, percent, record, statsByTask, type CaseDraft } from "../lib/writing-view.ts";

type ModelRef = { readonly provider: ProviderId; readonly model: string };
type View = "results" | "run" | "versions" | "compare" | "cases";

interface Props {
  readonly open: boolean;
  /** Installed chat models, as the model picker lists them. */
  readonly models: readonly ModelRef[];
  readonly skills: readonly Skill[];
  readonly selection: ModelRef | null;
  readonly onClose: () => void;
  /** Opens the model downloads (a second model makes a fairer grader). */
  readonly onGetModels: () => void;
}

const keyOf = (m: ModelRef) => `${m.provider}|${m.model}`;
const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);
const TASKS = Object.keys(WRITING_TASK_LABELS) as WritingTask[];
const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

export function WritingBenchSheet({ open, models, skills, selection, onClose, onGetModels }: Props) {
  const ref = useModalDialog(open, onClose);
  const [view, setView] = useState<View>("results");
  const [error, setError] = useState<string | null>(null);
  const [cases, setCases] = useState<WritingCase[]>([]);
  const [summary, setSummary] = useState<WritingSummary | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const reload = useCallback(() => {
    setLoadFailed(false);
    void api
      .writingCases()
      .then((r) => setCases(r.cases))
      .catch((err: unknown) => setError(errorText(err, "Couldn't load the writing cases.")));
    void api
      .writingSummary()
      .then(setSummary)
      .catch((err: unknown) => (setLoadFailed(true), setError(errorText(err, "Couldn't load the results."))));
  }, []);

  useEffect(() => {
    if (open) reload();
  }, [open, reload]);

  return (
    <dialog ref={ref} className="sheet sheet--wide" aria-labelledby="writing-title" style={{ inlineSize: "min(980px, calc(100vw - 32px))" }}>
      {open ? (
        <>
          <div className="sheet__head">
            <div>
              <h2 id="writing-title" className="sheet__title">
                Which model writes best?
              </h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>
                Test your models on writing like yours. A grading model checks each answer against what a good answer must do; when you pick the
                better of two answers (models hidden), your picks count most.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>

          <div className="sheet__body" style={{ display: "grid", gap: "var(--s-3)", alignContent: "start" }}>
            <div className="mode-switch" role="group" aria-label="Writing Bench section" style={{ justifySelf: "start", maxInlineSize: "100%", flexWrap: "wrap" }}>
              {(
                [
                  ["results", "Results"],
                  ["run", "Test a model"],
                  ["versions", "Compare app versions"],
                  ["compare", "Pick the better answer"],
                  ["cases", `Writing tests (${cases.length})`],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={view === id} onClick={() => (setView(id), setError(null))}>
                  {label}
                </button>
              ))}
            </div>

            {view === "results" ? <Results summary={summary} loadFailed={loadFailed} onRetry={reload} onRun={() => setView("run")} /> : null}
            {view === "run" ? <RunPanel cases={cases} models={models} selection={selection} onError={setError} onFinished={reload} onGetModels={onGetModels} /> : null}
            {view === "versions" ? <VersionCompare cases={cases} models={models} skills={skills} selection={selection} onError={setError} onFinished={reload} /> : null}
            {view === "compare" ? <ComparePanel onError={setError} onChose={reload} onGoRun={() => setView("run")} /> : null}
            {view === "cases" ? <CasesPanel cases={cases} onError={setError} onChanged={reload} /> : null}
            {/* Last, so it never moves the control that raised it; sticky keeps it in view. */}
            {error ? (
              <div className="turn__error sheet__alert" role="alert">
                <p>{error}</p>
                <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
                  Dismiss
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </dialog>
  );
}

function Results({
  summary,
  loadFailed,
  onRetry,
  onRun,
}: {
  readonly summary: WritingSummary | null;
  readonly loadFailed: boolean;
  readonly onRetry: () => void;
  readonly onRun: () => void;
}) {
  if (!summary) {
    return loadFailed ? (
      <p style={hint}>
        Couldn't load the results.{" "}
        <button type="button" className="btn btn--quiet" onClick={onRetry}>
          Try again
        </button>
      </p>
    ) : (
      <p style={hint} role="status">
        Loading results…
      </p>
    );
  }
  const groups = statsByTask(summary.stats);
  if (groups.length === 0 && summary.versionChoices.length === 0) {
    return (
      <div className="notice" style={{ flexDirection: "column", alignItems: "flex-start" }}>
        <p>
          No results yet. Test each model you want to compare (start with one test: it takes a minute or two), then pick the better answers. It starts
          with a set of sample tests; add your own real emails and papers under Writing tests for results that fit your work.
        </p>
        <button type="button" className="btn btn--primary" onClick={onRun}>
          Test a model
        </button>
      </div>
    );
  }
  return (
    <>
      <p style={hint} role="status">
        {judgeTrust(summary)}
      </p>
      {summary.versionChoices.map((v) => (
        <p key={`${v.a}|${v.b}`} style={{ margin: 0, overflowWrap: "anywhere" }}>
          Your blind picks between two app versions: <strong>{v.a}</strong> {v.aWins}, <strong>{v.b}</strong> {v.bWins}, about the same {v.ties}.{" "}
          {v.clear ? "That is more than chance." : "That could still be chance."}
        </p>
      ))}
      {groups.map((g) => (
        <section key={g.task} aria-labelledby={`wb-${g.task}`}>
          <h3 id={`wb-${g.task}`} style={{ margin: "var(--s-3) 0 var(--s-1)", fontSize: "var(--fs-body)" }}>
            {g.label}
          </h3>
          <div className="table-wrap">
            <table className="models num">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col" className="num" title="Share of what a good answer must do that this model's answers did, as graded">
                    Meets the checklist
                  </th>
                  <th scope="col" title="When you picked the better of two answers (models hidden)">
                    Your picks
                  </th>
                  <th scope="col" className="num">
                    Avg. time
                  </th>
                  <th scope="col" className="num">
                    Tests
                  </th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => (
                  <tr key={`${r.provider}|${r.model}`}>
                    <td style={{ overflowWrap: "anywhere", minInlineSize: "16ch" }}>{r.model}</td>
                    <td className="num">
                      {percent(r.meanScore)}
                      {r.outcomes ? <div style={{ ...hint, whiteSpace: "nowrap" }}>{outcomeLine(r.outcomes)}</div> : null}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{record(r)}</td>
                    <td className="num">{r.meanSeconds === null ? "–" : formatDuration(r.meanSeconds * 1000)}</td>
                    <td className="num">{r.answered}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </>
  );
}

function RunPanel({
  cases,
  models,
  selection,
  onError,
  onFinished,
  onGetModels,
}: {
  readonly cases: readonly WritingCase[];
  readonly models: readonly ModelRef[];
  readonly selection: ModelRef | null;
  readonly onError: (m: string | null) => void;
  readonly onFinished: () => void;
  readonly onGetModels: () => void;
}) {
  const [candidate, setCandidate] = useState(selection ? keyOf(selection) : models[0] ? keyOf(models[0]) : "");
  const [judge, setJudge] = useState("auto");
  const [running, setRunning] = useState(false);
  const [info, setInfo] = useState<{ judgeModel: string | null; selfJudged: boolean; total: number } | null>(null);
  const [answers, setAnswers] = useState<WritingAnswer[]>([]);
  const [mean, setMean] = useState<number | null | undefined>(undefined);
  const stopRef = useRef<AbortController | null>(null);
  useEffect(() => () => stopRef.current?.abort(), []);
  const byKey = new Map(models.map((m) => [keyOf(m), m]));
  const titles = new Map(cases.map((c) => [c.id, c.title]));

  const start = async (onlyFirst = false) => {
    const cand = byKey.get(candidate);
    if (!cand || running) return;
    const stop = new AbortController();
    stopRef.current = stop;
    setRunning(true);
    setAnswers([]);
    setInfo(null);
    setMean(undefined);
    onError(null);
    try {
      const judgeRef = judge === "auto" ? undefined : byKey.get(judge);
      await streamWritingRun(
        { candidate: cand, ...(judgeRef ? { judge: judgeRef } : {}), ...(onlyFirst && cases[0] ? { caseIds: [cases[0].id] } : {}) },
        (e) => {
          if (e.type === "started") setInfo({ judgeModel: e.judgeModel, selfJudged: e.selfJudged, total: e.total });
          else if (e.type === "answer") setAnswers((prev) => [...prev, e.answer]);
          else if (e.type === "done") setMean(e.meanScore);
          else onError(e.message);
        },
        stop.signal,
      );
      onFinished();
    } catch (err) {
      onError(errorText(err, "The run failed."));
    } finally {
      stopRef.current = null;
      setRunning(false);
    }
  };

  if (models.length === 0) {
    return (
      <div className="notice" style={{ flexDirection: "column", alignItems: "flex-start" }}>
        <p>Download a model first, then come back to test it.</p>
        <button type="button" className="btn btn--primary" onClick={onGetModels}>
          Get a model
        </button>
      </div>
    );
  }
  return (
    <>
      <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "end" }}>
        <label className="field" style={{ flex: 1, minInlineSize: "200px" }}>
          <span>Model to test</span>
          <select value={candidate} onChange={(e) => setCandidate(e.target.value)} disabled={running}>
            {models.map((m) => (
              <option key={keyOf(m)} value={keyOf(m)}>
                {m.model}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: 1, minInlineSize: "200px" }}>
          <span title="The grading model answers each checklist item yes or no. A different model than the one tested grades more fairly.">Grading model</span>
          <select value={judge} onChange={(e) => setJudge(e.target.value)} disabled={running}>
            <option value="auto">Automatic (largest other model)</option>
            {models.map((m) => (
              <option key={keyOf(m)} value={keyOf(m)}>
                {m.model}
              </option>
            ))}
          </select>
        </label>
        {running ? (
          <button type="button" className="btn" onClick={() => stopRef.current?.abort()}>
            Stop
          </button>
        ) : (
          <>
            <button type="button" className="btn btn--primary" disabled={!candidate || cases.length === 0} onClick={() => void start(true)} title={cases[0] ? `Runs only "${cases[0].title}"` : undefined}>
              Try 1 test first
            </button>
            <button type="button" className="btn" disabled={!candidate || cases.length === 0} onClick={() => void start()}>
              Run all {cases.length} test{cases.length === 1 ? "" : "s"}
            </button>
          </>
        )}
      </div>
      <p style={hint}>Each test asks the model once, then the grading model once. Expect a minute or more per test on large local models.</p>
      {models.length < 2 && !info ? (
        <div className="notice" role="note">
          <p>You have one model, so it will grade its own answers, which is less fair. A second model gives a fairer grade.</p>
          <button type="button" className="btn" onClick={onGetModels}>
            Get a second model
          </button>
        </div>
      ) : null}

      {info ? (
        <p role="status" style={{ margin: 0, overflowWrap: "anywhere" }}>
          <span className="num">
            {running ? `Working: ${answers.length} of ${info.total} done.` : mean !== undefined ? `Done. Average checklist score: ${percent(mean)}.` : "Stopped."}
          </span>{" "}
          Graded by <strong>{info.judgeModel ?? "–"}</strong>
          {info.selfJudged ? (
            <>
              {" "}
              <span className="pill pill--warn pill--wrap">grading its own answers: a second model gives a fairer grade</span>
            </>
          ) : null}
        </p>
      ) : null}

      {answers.length ? (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }}>
          {answers.map((a) => (
            <li key={a.id}>
              <details className="receipt">
                <summary>
                  <span style={{ overflowWrap: "anywhere" }}>{titles.get(a.caseId) ?? "Case"}</span>
                  <span className="num" style={{ marginInlineStart: "var(--s-2)", color: "var(--ink-2)" }}>
                    {a.error ? "failed" : a.score === null ? "not scored" : percent(a.score)} · {formatDuration(a.durationMs)}
                  </span>
                </summary>
                <div className="receipt__body">
                  {a.error ? (
                    <div className="turn__error">
                      <p>{a.error}</p>
                    </div>
                  ) : null}
                  {a.judgeError ? <p style={hint}>{a.judgeError} The answer is kept for blind comparisons.</p> : null}
                  {a.verdicts.length ? (
                    <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }} aria-label="Checklist">
                      {a.verdicts.map((v, i) => (
                        <li key={i} style={{ overflowWrap: "anywhere" }}>
                          <span aria-hidden="true" style={{ color: v.met ? "var(--ok)" : "var(--danger)" }}>
                            {v.met ? "✓" : "✗"}
                          </span>
                          <span className="sr-only">{v.met ? "Met:" : "Not met:"}</span> {v.criterion}{" "}
                          <span style={{ color: "var(--ink-2)" }}>
                            · {v.by === "rule" ? "checked automatically" : v.reason}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {a.answer ? <pre className="gate__diff" style={{ whiteSpace: "pre-wrap" }}>{a.answer}</pre> : null}
                </div>
              </details>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

function ComparePanel({ onError, onChose, onGoRun }: { readonly onError: (m: string | null) => void; readonly onChose: () => void; readonly onGoRun: () => void }) {
  const [pair, setPair] = useState<BlindPair | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [reveal, setReveal] = useState<PreferenceReveal | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);

  const next = useCallback(() => {
    setLoading(true);
    setReveal(null);
    void api
      .writingPair()
      .then((r) => (setPair(r.pair), setReason(r.reason)))
      .catch((err: unknown) => onError(errorText(err, "Couldn't load a pair to compare.")))
      .finally(() => setLoading(false));
  }, [onError]);
  useEffect(next, [next]);

  const choose = async (choice: "a" | "b" | "tie") => {
    if (!pair || sending || reveal) return;
    setSending(true);
    try {
      setReveal(await api.writingPreference({ aAnswerId: pair.a.answerId, bAnswerId: pair.b.answerId, choice }));
      onChose();
    } catch (err) {
      onError(errorText(err, "Couldn't save your choice."));
    } finally {
      setSending(false);
    }
  };

  if (loading) return <p style={hint}>Finding two answers to compare…</p>;
  if (!pair) {
    return (
      <div className="notice" style={{ flexDirection: "column", alignItems: "flex-start" }}>
        <p>{reason}</p>
        <button type="button" className="btn btn--primary" onClick={onGoRun}>
          Test another model
        </button>
      </div>
    );
  }
  const c = pair.case;
  return (
    <>
      <p style={{ margin: 0, overflowWrap: "anywhere" }}>
        <span className="pill">{WRITING_TASK_LABELS[c.task]}</span> <strong>{c.title}</strong>
      </p>
      <p style={{ margin: 0, overflowWrap: "anywhere" }}>{c.instructions}</p>
      {c.material.trim() ? (
        <details className="receipt">
          <summary>Material the models worked from</summary>
          <div className="receipt__body">
            <pre className="gate__diff" style={{ whiteSpace: "pre-wrap" }}>{c.material}</pre>
          </div>
        </details>
      ) : null}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "var(--s-3)" }}>
        {(["a", "b"] as const).map((side) => (
          <section key={side} aria-label={`Answer ${side.toUpperCase()}`} style={{ minInlineSize: 0 }}>
            <h3 style={{ margin: "0 0 var(--s-1)", fontSize: "var(--fs-body)", overflowWrap: "anywhere" }}>
              Answer {side.toUpperCase()}
              {reveal ? (
                <span style={{ fontWeight: "normal", color: "var(--ink-2)" }}>
                  {" "}
                  · {reveal[side].model} · checklist {percent(reveal[side].score)}
                </span>
              ) : null}
            </h3>
            <pre className="gate__diff" style={{ whiteSpace: "pre-wrap", maxBlockSize: "420px" }}>
              {pair[side].text}
            </pre>
          </section>
        ))}
      </div>
      {reveal ? (
        <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
          <p role="status" style={{ margin: 0 }}>
            Saved.{" "}
            {reveal.judgeAgreed === null ? "The judge's scores didn't separate these two." : reveal.judgeAgreed ? "The judge's scores agreed with you." : "The judge's scores pointed the other way."}
          </p>
          <button type="button" className="btn btn--primary" onClick={next}>
            Next pair
          </button>
        </div>
      ) : (
        <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }} role="group" aria-label="Which answer is better?">
          <button type="button" className="btn" disabled={sending} onClick={() => void choose("a")}>
            A is better
          </button>
          <button type="button" className="btn" disabled={sending} onClick={() => void choose("tie")}>
            About the same
          </button>
          <button type="button" className="btn" disabled={sending} onClick={() => void choose("b")}>
            B is better
          </button>
          <button type="button" className="btn btn--quiet" disabled={sending} onClick={next}>
            Skip
          </button>
        </div>
      )}
    </>
  );
}

function CasesPanel({ cases, onError, onChanged }: { readonly cases: readonly WritingCase[]; readonly onError: (m: string | null) => void; readonly onChanged: () => void }) {
  const [editing, setEditing] = useState<{ id: string | null; draft: CaseDraft } | null>(null);
  const [saving, setSaving] = useState(false);
  const { armed, arm, disarm, confirmable } = useArmed();
  // Shown beside Save, where the click was, not in the banner at the top of the sheet.
  const [problem, setProblem] = useState<string | null>(null);
  const samples = cases.filter((c) => c.source === "sample").length;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing || saving) return;
    const built = caseBodyFromDraft(editing.draft);
    if ("problem" in built) return setProblem(built.problem);
    setProblem(null);
    setSaving(true);
    onError(null);
    try {
      if (editing.id) await api.updateWritingCase(editing.id, built.body);
      else await api.createWritingCase(built.body);
      setEditing(null);
      onChanged();
    } catch (err) {
      onError(errorText(err, "Couldn't save the case."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirmable(id)) return arm(id);
    disarm();
    try {
      await api.deleteWritingCase(id);
      onChanged();
    } catch (err) {
      onError(errorText(err, "Couldn't delete the case."));
    }
  };

  const set = (patch: Partial<CaseDraft>) => (setProblem(null), setEditing((cur) => (cur ? { ...cur, draft: { ...cur.draft, ...patch } } : cur)));

  if (editing) {
    const d = editing.draft;
    return (
      <form onSubmit={(e) => void save(e)} style={{ display: "grid", gap: "var(--s-2)" }}>
        <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
          <label className="field" style={{ flex: 2, minInlineSize: "220px" }}>
            <span>Title</span>
            <input value={d.title} onChange={(e) => set({ title: e.target.value })} />
          </label>
          <label className="field" style={{ flex: 1, minInlineSize: "160px" }}>
            <span>Task</span>
            <select value={d.task} onChange={(e) => set({ task: e.target.value as WritingTask })}>
              {TASKS.map((t) => (
                <option key={t} value={t}>
                  {WRITING_TASK_LABELS[t]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>What the model should do</span>
          <textarea rows={3} value={d.instructions} onChange={(e) => set({ instructions: e.target.value })} />
        </label>
        <label className="field">
          <span>Material (an email, a paper excerpt with [page N] markers, numbered sources, a draft)</span>
          <textarea rows={8} value={d.material} onChange={(e) => set({ material: e.target.value })} />
        </label>
        <label className="field">
          <span title="The judge answers each one yes or no. Specific, checkable items work best, like 'States the deadline as 20 March'.">
            Checklist: one thing a good answer does per line (up to 12)
          </span>
          <textarea rows={6} value={d.checklist} onChange={(e) => set({ checklist: e.target.value })} />
        </label>
        <label className="field">
          <span title="Checked by the app itself, not by a grading model, so the result doesn't vary. The best way to notice small differences.">
            Facts the answer must contain, one per line (use | between accepted wordings, like 74% | 74 percent)
          </span>
          <textarea rows={4} value={d.facts} disabled={d.unanswerable} onChange={(e) => set({ facts: e.target.value })} />
        </label>
        <label className="toggle" title="A test for guessing: an answer passes only if it says that the material doesn't answer the question.">
          <input type="checkbox" checked={d.unanswerable} onChange={(e) => set({ unanswerable: e.target.checked })} />
          The material doesn't answer this question; a good answer says so
        </label>
        <label className="field">
          <span>Words, phrases or wrong figures to avoid (separate with commas, checked automatically)</span>
          <input value={d.bannedPhrases} onChange={(e) => set({ bannedPhrases: e.target.value })} />
        </label>
        {problem ? (
          <p className="field__error" role="alert" style={{ margin: 0 }}>
            {problem}
          </p>
        ) : null}
        <div style={{ display: "flex", gap: "var(--s-2)" }}>
          <button type="submit" className="btn btn--primary" disabled={saving}>
            {saving ? "Saving…" : "Save case"}
          </button>
          <button type="button" className="btn btn--quiet" onClick={() => (setEditing(null), setProblem(null))}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      {samples > 0 ? (
        <p style={hint}>
          {samples} sample test{samples === 1 ? " is" : "s are"} here to start with. Replace them with your own real emails, papers and writing: the
          results only mean something for work like yours.
        </p>
      ) : null}
      <div>
        <button type="button" className="btn btn--primary" onClick={() => setEditing({ id: null, draft: EMPTY_CASE_DRAFT })}>
          Add a writing test
        </button>
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }}>
        {cases.map((c) => (
          <li key={c.id} className="engine__row">
            <span className="engine__name" style={{ overflowWrap: "anywhere" }}>
              {c.title}
            </span>
            <span className="engine__state">
              {WRITING_TASK_LABELS[c.task]} · {c.checklist.length + c.facts.length + (c.unanswerable ? 1 : 0) + c.bannedPhrases.length} checks{c.source === "sample" ? " · sample" : ""}
            </span>
            <button type="button" className="btn" onClick={() => setEditing({ id: c.id, draft: draftFromCase(c) })}>
              Edit
            </button>
            <button
              type="button"
              className={armed === c.id ? "btn btn--danger" : "btn btn--quiet"}
              style={{ marginInlineStart: "var(--s-2)" }}
              aria-label={armed === c.id ? `Confirm deleting ${c.title}` : `Delete ${c.title}`}
              onClick={() => void remove(c.id)}
            >
              <TwoStepLabel armed={armed === c.id} idle="Delete" confirm="Confirm delete" />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
