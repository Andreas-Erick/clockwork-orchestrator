import { useEffect, useRef, useState } from "react";
import {
  MAX_PAGES_TO_READ,
  MAX_RESEARCH_STEPS,
  type ProviderId,
  type ReportSource,
  type ResearchGap,
  type ResearchGathered,
  type ResearchReportEvent,
  type ResearchSearchSource,
  type ResearchStep,
} from "@co/core";
import { ApiError, api, streamResearchReport } from "../api/client.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { folderSearch } from "../lib/readiness.ts";
import { Markdown } from "../lib/markdown.tsx";
import { ClaimSection } from "./ClaimSection.tsx";
import { FolderPicker, type FolderControls } from "./FolderPicker.tsx";
import { NeedsModel } from "./NeedsModel.tsx";
import { TwoStepLabel } from "./TwoStepLabel.tsx";
import { SOURCE_KIND_LABEL, defaultPicks, gapSteps, mergeGathered, mergePicks, pagesToRead, reportSources, reportTitle, type SourcePick } from "../lib/research-view.ts";

interface Props {
  readonly open: boolean;
  /** Filled in when the sheet is opened from a reply ("Look this up"); empty otherwise. */
  readonly initialQuestion: string;
  readonly folders: FolderControls;
  /** The folder being made searchable right now, if any. */
  readonly preparingId: string | null;
  readonly onPrepareFolder: (id: string) => void;
  readonly onOpenInEditor: (text: string) => void;
  readonly onOpenWebSettings: () => void;
  readonly onGetModel: () => void;
  readonly selection: { readonly provider: ProviderId; readonly model: string } | null;
  readonly onClose: () => void;
}

type Stage = "ask" | "plan" | "sources" | "report";
type Done = Extract<ResearchReportEvent, { type: "done" }>;

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;
const SOURCES: readonly { id: ResearchSearchSource; label: string }[] = [
  { id: "scholar", label: "Papers" },
  { id: "arxiv", label: "Preprints" },
  { id: "wikipedia", label: "Wikipedia" },
  { id: "web", label: "Whole web" },
];

/** Research reports (ADR-0017): question → sub-questions and searches you approve → sources you pick → cited report. */
export function ResearchSheet({ open, initialQuestion, folders, preparingId, onPrepareFolder, onOpenInEditor, onOpenWebSettings, onGetModel, selection, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [stage, setStage] = useState<Stage>("ask");
  const [question, setQuestion] = useState("");
  const [useFolder, setUseFolder] = useState(true);
  const [useWeb, setUseWeb] = useState(false);
  const [steps, setSteps] = useState<ResearchStep[]>([]);
  const [gathered, setGathered] = useState<ResearchGathered | null>(null);
  const [picks, setPicks] = useState<ReadonlyMap<string, SourcePick>>(new Map());
  /** Second-round searches suggested for parts the first round left open; null before and after that round. */
  const [gaps, setGaps] = useState<ResearchGap[] | null>(null);
  const [sectioned, setSectioned] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [pageNotes, setPageNotes] = useState<string[]>([]);
  const [done, setDone] = useState<Done | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  /** "Whole web" needs a search key; null until known. */
  const [wholeWeb, setWholeWeb] = useState<boolean | null>(null);
  const discard = useArmed();
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!open) abortRef.current?.abort();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    void api
      .webStatus()
      .then((s) => setWholeWeb(s.braveConfigured))
      .catch(() => undefined);
  }, [open]);
  useEffect(() => {
    if (!open || !initialQuestion) return;
    setQuestion(initialQuestion.slice(0, 2_000));
    setUseWeb(true);
    // A report that is still open isn't thrown away for a new question.
    setError(stage === "ask" ? null : "Your last research is still open. Press Start over to look up the new question.");
    // only opening the sheet with a question fills it in
  }, [open, initialQuestion]);

  const folder = folders.workspaces.find((w) => w.id === folders.workspaceId) ?? null;
  const searchState = folder ? folderSearch(folder, preparingId) : null;
  const folderUsable = searchState === "ready";
  const folderForRun = useFolder && folderUsable ? folder : null;

  const run = async (label: string, fn: (signal: AbortSignal) => Promise<void>) => {
    if (busy) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(label);
    setError(null);
    try {
      await fn(ac.signal);
    } catch (err) {
      if (!ac.signal.aborted) setError(err instanceof ApiError ? err.message : "Something went wrong. Try again.");
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setBusy(null);
    }
  };

  const plan = () =>
    run("Breaking the question into parts…", async (signal) => {
      if (!selection) return;
      const result = await api.researchPlan({ question, ...selection, web: useWeb, ...(folderForRun ? { workspaceId: folderForRun.id } : {}) }, signal);
      setSteps(result.steps);
      setStage("plan");
    });

  const gather = () =>
    run(useWeb ? "Searching…" : "Searching your folder…", async (signal) => {
      const result = await api.researchGather({ question, steps, ...(folderForRun ? { workspaceId: folderForRun.id } : {}) }, signal);
      setGathered(result);
      setPicks(defaultPicks(result.candidates));
      setStage("sources");
      if (!useWeb || !selection || result.candidates.length > 60) return;
      // One extra round at most: the model names what is still missing, and the user approves each new search.
      setBusy("Checking what the sources leave open…");
      try {
        const found = await api.researchGaps({ question, ...selection, steps, candidates: result.candidates, passages: result.passages }, signal);
        if (found.gaps.length) setGaps(found.gaps);
      } catch (err) {
        if (!signal.aborted) setGathered({ ...result, problems: [...result.problems, err instanceof ApiError ? err.message : "Couldn't check for gaps."] });
      }
    });

  const searchGaps = () =>
    run("Searching again…", async (signal) => {
      if (!gathered || !gaps) return;
      const more = await api.researchGather({ question, steps: gapSteps(steps, gaps) }, signal);
      setPicks((cur) => mergePicks(cur, more.candidates));
      setGathered(mergeGathered(gathered, more));
      setGaps(null);
    });

  const write = () =>
    run("Writing the report…", async (signal) => {
      if (!selection || !gathered) return;
      setText("");
      setPageNotes([]);
      setDone(null);
      setSaved(null);
      setStage("report");
      await streamResearchReport(
        { question, ...selection, steps, passages: gathered.passages, sources: reportSources(gathered.candidates, picks), sectioned },
        (ev) => {
          if (ev.type === "stage") setBusy(ev.label);
          else if (ev.type === "text") setText((t) => t + ev.delta);
          else if (ev.type === "replace") setText(ev.text);
          else if (ev.type === "page") setPageNotes((n) => [...n, ev.ok ? `Read ${ev.url}` : `Couldn't read ${ev.url} (${ev.detail}); used its abstract instead.`]);
          else if (ev.type === "done") (setText(ev.report), setDone(ev));
          else if (ev.type === "error") setError(ev.message);
        },
        signal,
      );
    });

  const save = () =>
    run("Saving…", async () => {
      if (!folder || !done) return;
      const res = await api.saveReport({ workspaceId: folder.id, title: reportTitle(done.report, question), markdown: withSources(done.report, done.sources) });
      setSaved(`Saved as ${res.path} in ${res.folder}.`);
    });

  const restart = () => {
    abortRef.current?.abort();
    setStage("ask");
    setSteps([]);
    setGathered(null);
    setGaps(null);
    setText("");
    setDone(null);
    setSaved(null);
    setError(null);
  };

  /** Sources or a finished report are work: throwing them away takes a second click unless the report was kept. */
  const startOver = () => {
    if ((gathered || text) && !saved && !discard.confirmable("discard")) return discard.arm("discard");
    discard.disarm();
    restart();
  };
  const back = () => {
    abortRef.current?.abort();
    setError(null);
    setStage((s) => (s === "report" ? "sources" : s === "sources" ? "plan" : "ask"));
  };

  const editStep = (i: number, patch: Partial<ResearchStep>) => setSteps((cur) => cur.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const outgoing = steps.filter((s) => s.query !== null && s.query.trim().length >= 2);
  const reading = pagesToRead(picks);

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="research-title" style={{ inlineSize: "min(900px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="research-title">Research report</h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>
                A cited report from your folder and, if you choose, the web. You see every search and page before it goes out.
              </p>
            </div>
            <div style={{ display: "flex", gap: "var(--s-2)" }}>
              {stage !== "ask" ? (
                <>
                  <button type="button" className="btn btn--quiet" disabled={busy !== null} onClick={back}>
                    Back
                  </button>
                  <button type="button" className={discard.armed ? "btn btn--danger" : "btn btn--quiet"} onClick={startOver}>
                    <TwoStepLabel armed={discard.armed !== null} idle="Start over" confirm="Discard this?" />
                  </button>
                </>
              ) : null}
              <button type="button" className="btn btn--quiet" onClick={onClose}>
                Close
              </button>
            </div>
          </div>

          <div className="panel__body" style={{ display: "grid", gap: "var(--s-3)" }}>
            {stage === "ask" ? (
              <>
                <div className="field">
                  <label htmlFor="research-q">Question</label>
                  <textarea id="research-q" data-autofocus rows={3} maxLength={2000} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. Does a four-day work week change how much people get done?" />
                </div>
                <FolderPicker {...folders} />
                {folder ? (
                  <label className="toggle">
                    <input type="checkbox" checked={useFolder && folderUsable} disabled={!folderUsable} onChange={(e) => setUseFolder(e.target.checked)} />
                    Search this folder
                  </label>
                ) : null}
                {folder && searchState === "sensitive" ? <p style={hint}>{folder.name} is marked sensitive, so reports can't search it.</p> : null}
                {folder && (searchState === "unprepared" || searchState === "preparing") ? (
                  <div className="notice" role="status">
                    <p>{searchState === "preparing" ? `Preparing ${folder.name} for search…` : `${folder.name} isn't ready to search yet.`}</p>
                    <button type="button" className="btn" disabled={preparingId !== null} onClick={() => onPrepareFolder(folder.id)}>
                      Prepare it now
                    </button>
                  </div>
                ) : null}
                <label className="toggle">
                  <input type="checkbox" checked={useWeb} onChange={(e) => setUseWeb(e.target.checked)} />
                  Also search the web (you'll approve each search first)
                </label>
                {selection ? (
                  <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap", alignItems: "center" }}>
                    <button type="button" className="btn btn--primary" disabled={question.trim().length < 5 || busy !== null || (!folderForRun && !useWeb)} onClick={() => void plan()}>
                      Plan the research
                    </button>
                    {question.trim().length < 5 ? (
                      <span style={hint}>Type your question to start.</span>
                    ) : !folderForRun && !useWeb ? (
                      <span style={hint}>Choose where to look: a folder, the web, or both.</span>
                    ) : null}
                  </div>
                ) : (
                  <NeedsModel onGetModel={onGetModel} />
                )}
              </>
            ) : null}

            {stage === "plan" ? (
              <>
                <p style={hint}>
                  {useWeb
                    ? `Check the searches. Only the ${outgoing.length} search${outgoing.length === 1 ? "" : "es"} below will leave your computer, exactly as written. Nothing has been sent yet.`
                    : "Check the parts of the question. Only your folder is searched."}
                </p>
                <ol style={{ margin: 0, paddingInlineStart: "var(--s-5)", display: "grid", gap: "var(--s-3)" }}>
                  {steps.map((s, i) => (
                    <li key={i} style={{ display: "grid", gap: "var(--s-1)" }}>
                      <input aria-label={`Part ${i + 1}`} value={s.question} maxLength={400} onChange={(e) => editStep(i, { question: e.target.value })} />
                      {useWeb ? (
                        <span style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "center" }}>
                          <input
                            aria-label={`Web search for part ${i + 1}`}
                            style={{ flex: 1, minInlineSize: "200px" }}
                            value={s.query ?? ""}
                            maxLength={300}
                            placeholder="No web search for this part"
                            onChange={(e) => editStep(i, { query: e.target.value === "" ? null : e.target.value })}
                          />
                          <select aria-label={`Where to search for part ${i + 1}`} value={s.source} onChange={(e) => editStep(i, { source: SOURCES.find((o) => o.id === e.target.value)?.id ?? "scholar" })}>
                            {SOURCES.map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.id === "web" && wholeWeb === false ? "Whole web (needs a free key)" : o.label}
                              </option>
                            ))}
                          </select>
                        </span>
                      ) : null}
                      {steps.length > 1 ? (
                        <button type="button" className="btn btn--quiet" style={{ justifySelf: "start" }} onClick={() => setSteps((cur) => cur.filter((_, j) => j !== i))}>
                          Remove this part
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ol>
                {wholeWeb === false && steps.some((s) => s.source === "web" && s.query) ? (
                  <div className="notice" role="note">
                    <p>Searching the whole web needs a free key. Papers, preprints and Wikipedia work without one.</p>
                    <button type="button" className="btn" onClick={onOpenWebSettings}>
                      Add a key
                    </button>
                  </div>
                ) : null}
                <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                  {steps.length < MAX_RESEARCH_STEPS ? (
                    <button type="button" className="btn btn--quiet" onClick={() => setSteps((cur) => [...cur, { question: "", query: null, source: "scholar" }])}>
                      Add a part
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busy !== null || steps.some((s) => s.question.trim().length < 3 || (s.query !== null && s.query.trim().length < 2))}
                    onClick={() => void gather()}
                  >
                    {useWeb && outgoing.length ? `Send ${outgoing.length} search${outgoing.length === 1 ? "" : "es"}` : "Search my folder"}
                  </button>
                </div>
              </>
            ) : null}

            {stage === "sources" && gathered ? (
              <>
                <p style={hint}>
                  {gathered.passages.length} passage{gathered.passages.length === 1 ? "" : "s"} from your folder
                  {gathered.candidates.length ? `, ${gathered.candidates.length} web source${gathered.candidates.length === 1 ? "" : "s"}` : ""}. Opening a page sends its
                  address; unopened sources are used by their abstract. Up to {MAX_PAGES_TO_READ} pages.
                </p>
                {gathered.problems.map((p, i) => (
                  <p key={i} style={{ ...hint, color: "var(--warn)" }}>
                    {p}
                  </p>
                ))}
                {gaps ? (
                  <div style={{ border: "1px solid var(--hairline)", borderRadius: "var(--r-sm)", padding: "var(--s-3)", display: "grid", gap: "var(--s-2)" }}>
                    <p style={{ margin: 0 }}>
                      {gaps.length === 1 ? "One part still looks open." : `${gaps.length} parts still look open.`} Send {gaps.length === 1 ? "this search" : "these searches"} too? Nothing goes out until you press the button.
                    </p>
                    {gaps.map((g) => (
                      <label key={g.step} style={{ display: "grid", gap: "var(--s-1)" }}>
                        <span style={hint}>
                          Part {g.step + 1} ({g.status === "partly" ? "partly answered" : "not answered"}): {steps[g.step]?.question} · {SOURCES.find((o) => o.id === g.source)?.label}
                        </span>
                        <input value={g.query} maxLength={300} onChange={(e) => setGaps((cur) => cur?.map((x) => (x.step === g.step ? { ...x, query: e.target.value } : x)) ?? null)} />
                      </label>
                    ))}
                    <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                      <button type="button" className="btn btn--primary" disabled={busy !== null || gaps.some((g) => g.query.trim().length < 2)} onClick={() => void searchGaps()}>
                        Send {gaps.length} search{gaps.length === 1 ? "" : "es"}
                      </button>
                      <button type="button" className="btn btn--quiet" onClick={() => setGaps(null)}>
                        Skip
                      </button>
                    </div>
                  </div>
                ) : null}
                {gathered.candidates.length ? (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)", maxBlockSize: "45vh", overflow: "auto" }}>
                    {gathered.candidates.map((c) => {
                      const p = picks.get(c.url) ?? { use: false, read: false };
                      const set = (next: SourcePick) => setPicks((cur) => new Map(cur).set(c.url, next));
                      return (
                        <li key={c.url} style={{ border: "1px solid var(--hairline)", borderRadius: "var(--r-sm)", padding: "var(--s-2) var(--s-3)", display: "grid", gap: "var(--s-1)" }}>
                          <strong style={{ overflowWrap: "anywhere" }}>{c.title}</strong>
                          <span style={{ ...hint, overflowWrap: "anywhere" }}>
                            {[c.authors.slice(0, 3).join(", "), c.year, c.venue].filter(Boolean).join(" · ")} · for part {c.step + 1} · {c.url}
                          </span>
                          {c.snippet ? <span style={{ ...hint, display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{c.snippet}</span> : null}
                          <span style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap" }}>
                            <label className="toggle">
                              <input type="checkbox" checked={p.use} onChange={(e) => set({ use: e.target.checked, read: e.target.checked && p.read })} />
                              Use
                            </label>
                            <label className="toggle">
                              <input
                                type="checkbox"
                                checked={p.use && p.read}
                                disabled={!p.use || (!p.read && reading >= MAX_PAGES_TO_READ)}
                                onChange={(e) => set({ use: true, read: e.target.checked })}
                              />
                              Open the page
                            </label>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {gathered.passages.length === 0 && gathered.candidates.length === 0 ? (
                  <p style={{ ...hint, color: "var(--warn)" }}>Nothing was found to write from. Go back and change the searches, or search the web too.</p>
                ) : null}
                <label className="toggle" title="Each part is written from its own passages, then the summary from the finished parts. Slower, and not yet shown to be better.">
                  <input type="checkbox" checked={sectioned} onChange={(e) => setSectioned(e.target.checked)} />
                  Write one part at a time (experimental, slower)
                </label>
                <div>
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={busy !== null || (gathered.passages.length === 0 && reportSources(gathered.candidates, picks).length === 0)}
                    onClick={() => void write()}
                  >
                    {reading ? `Open ${reading} page${reading === 1 ? "" : "s"} and write the report` : "Write the report"}
                  </button>
                </div>
              </>
            ) : null}

            {stage === "report" ? (
              <>
                {pageNotes.map((n, i) => (
                  <p key={i} style={{ ...hint, overflowWrap: "anywhere" }}>
                    {n}
                  </p>
                ))}
                {text ? (
                  <div style={{ maxBlockSize: "55vh", overflow: "auto", overflowWrap: "anywhere" }}>
                    <Markdown source={text} />
                  </div>
                ) : null}
                {done ? <ReportFooter done={done} /> : null}
                {done ? (
                  <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                    <button type="button" className="btn" onClick={() => void navigator.clipboard.writeText(withSources(done.report, done.sources)).then(() => setSaved("Copied."), () => setError("Couldn't copy."))}>
                      Copy
                    </button>
                    {folder && !folder.readOnly ? (
                      <button type="button" className="btn" disabled={busy !== null} onClick={() => void save()}>
                        Save to {folder.name}
                      </button>
                    ) : null}
                    <button type="button" className="btn" onClick={() => onOpenInEditor(withSources(done.report, done.sources))}>
                      Open in Edit text
                    </button>
                    {saved ? <span style={hint} role="status">{saved}</span> : null}
                    {!folder || folder.readOnly ? <span style={hint}>To save reports, choose a folder the AI may write to.</span> : null}
                  </div>
                ) : null}
              </>
            ) : null}

            {busy ? (
              <p style={hint} role="status">
                {busy}{" "}
                <button type="button" className="btn btn--quiet" onClick={() => abortRef.current?.abort()}>
                  Stop
                </button>
              </p>
            ) : null}
            {error ? (
              <p role="alert" style={{ ...hint, color: "var(--danger)" }}>
                {error}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

/** The report plus where each numbered source is, so a copied or saved report can be checked later. */
function withSources(report: string, sources: readonly ReportSource[]): string {
  if (!sources.length) return report;
  return `${report}\n\n---\nSources given to the model:\n${sources.map((s) => `[${s.n}] ${s.title} (${SOURCE_KIND_LABEL[s.kind]}): ${s.location}`).join("\n")}\n`;
}

function ReportFooter({ done }: { readonly done: Done }) {
  const errors = done.citationCheck.problems.filter((p) => p.severity === "error");
  return (
    <div style={{ display: "grid", gap: "var(--s-1)" }}>
      <span className={errors.length ? "pill pill--warn pill--wrap" : "pill pill--ok"} style={{ justifySelf: "start" }}>
        {errors.length
          ? `${errors.length} citation problem${errors.length === 1 ? "" : "s"} left`
          : `${done.citationCheck.citationCount} citation${done.citationCheck.citationCount === 1 ? "" : "s"} checked${done.citationCheck.repaired ? " (fixed once)" : ""}`}
      </span>
      {done.citationCheck.problems.map((p, i) => (
        <p key={i} style={{ ...hint, color: p.severity === "error" ? "var(--danger)" : "var(--warn)" }}>
          {p.detail}
        </p>
      ))}
      {done.claimCheck ? <ClaimSection messageId={null} check={done.claimCheck} /> : null}
      <details>
        <summary style={hint}>Sources ({done.sources.length})</summary>
        <ol style={{ ...hint, paddingInlineStart: "var(--s-5)" }}>
          {done.sources.map((s) => (
            <li key={s.n} value={s.n} style={{ overflowWrap: "anywhere" }}>
              {s.title} · {SOURCE_KIND_LABEL[s.kind]} · {s.location}
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}
