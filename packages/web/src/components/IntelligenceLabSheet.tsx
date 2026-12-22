import { useEffect, useRef, useState } from "react";
import { BENCH_CATEGORY_LABELS, type BenchCaseInfo, type BenchCaseResult, type BenchRunSummary, type ProviderId } from "@co/core";
import { ApiError, api, streamBenchRun } from "../api/client.ts";
import { useModalDialog } from "../lib/hooks.ts";
import { NeedsModel } from "./NeedsModel.tsx";
import { OUTCOME_LABELS, OUTCOME_MARKS, labVerdict, outcomeLine } from "../lib/lab-view.ts";

const SIDE_LABELS = { raw: "Model alone", compound: "Model + Clockwork" } as const;
const TONE = { ok: "pill pill--ok", danger: "pill pill--warn", muted: "pill" } as const;

interface Props {
  readonly open: boolean;
  readonly selection: { provider: ProviderId; model: string } | null;
  readonly onGetModel: () => void;
  readonly onClose: () => void;
}

export function IntelligenceLabSheet({ open, selection, onGetModel, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [cases, setCases] = useState<BenchCaseInfo[]>([]);
  const [running, setRunning] = useState(false);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [results, setResults] = useState<BenchCaseResult[]>([]);
  const [summary, setSummary] = useState<BenchRunSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    void api
      .benchCases()
      .then((r) => setCases(r.cases))
      .catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Couldn't load the test questions."));
  }, [open]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const startBench = async () => {
    if (!selection || running) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setRunning(true);
    setError(null);
    setResults([]);
    setSummary(null);
    setProgressLabel("Starting the test…");

    try {
      await streamBenchRun(
        { provider: selection.provider, model: selection.model },
        (ev) => {
          if (ev.type === "started") {
            setCases(ev.cases);
          } else if (ev.type === "progress") {
            setProgressLabel(`Question ${ev.index + 1} · running ${ev.arm === "raw" ? "Model alone" : "Model + Clockwork"}…`);
          } else if (ev.type === "case_done") {
            setResults((prev) => [...prev, ev.result]);
          } else if (ev.type === "done") {
            setSummary(ev.summary);
            setProgressLabel(null);
          } else if (ev.type === "error") {
            setError(ev.message);
          }
        },
        ac.signal,
      );
    } catch (err) {
      if (!ac.signal.aborted) setError(err instanceof ApiError ? err.message : "The test didn't finish.");
    } finally {
      abortRef.current = null;
      setRunning(false);
      setProgressLabel(null);
    }
  };

  const stopBench = () => {
    abortRef.current?.abort();
    setRunning(false);
    setProgressLabel(null);
  };

  const verdict = summary ? labVerdict(summary) : null;
  return (
    <dialog ref={ref} className="sheet" aria-labelledby="lab-title" style={{ inlineSize: "min(860px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="lab-title">Test my model</h2>
              <p
                style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-small)", color: "var(--ink-2)" }}
              >
                Does Clockwork make your model smarter? Both sides get the same questions and documents{cases.length ? ` (${cases.length})` : ""}, and the app checks the answers itself.
              </p>
            </div>
            <div style={{ display: "flex", gap: "var(--s-2)" }}>
              {running ? (
                <button type="button" className="btn" onClick={stopBench}>
                  Stop
                </button>
              ) : selection ? (
                <button type="button" className="btn btn--primary" title={selection.model} onClick={() => void startBench()}>
                  Run the test on {selection.model}
                </button>
              ) : null}
              <button type="button" className="btn btn--quiet" onClick={onClose}>
                Close
              </button>
            </div>
          </div>

          {selection ? null : <NeedsModel onGetModel={onGetModel} />}

          {error ? (
            <div className="turn__error" role="alert">
              <p>{error}</p>
            </div>
          ) : null}

          {progressLabel ? (
            <p className="num" role="status" style={{ margin: 0, fontSize: "var(--fs-small)", color: "var(--accent)" }}>
              ● {progressLabel}
            </p>
          ) : null}

          {summary && verdict ? (
            <>
              <section className="lab-scorecard" aria-label="Test summary">
                {(["raw", "compound"] as const).map((side) => (
                  <div key={side} className={side === "compound" ? "lab-stat lab-stat--highlight" : "lab-stat"}>
                    <span className="lab-stat__label">{SIDE_LABELS[side]}</span>
                    <span className="lab-stat__value num">
                      {Math.round((summary[side].outcomes.right / summary.totalCases) * 100)}% <small>right</small>
                    </span>
                    <span className="lab-stat__meta num">{outcomeLine(summary[side].outcomes)}</span>
                    <span className="lab-stat__meta num">{summary[side].tokens.toLocaleString()} tok · {(summary[side].durationMs / 1000).toFixed(1)} s</span>
                  </div>
                ))}
              </section>
              <div role="status" style={{ display: "grid", gap: "var(--s-1)" }}>
                <span className={`${TONE[verdict.tone]} pill--wrap`} style={{ justifySelf: "start" }}>
                  {verdict.label}
                </span>
                <p style={{ margin: 0 }}>{verdict.detail}</p>
              </div>
            </>
          ) : null}

          <div className="lab-cases">
            {cases.map((c) => {
              const r = results.find((x) => x.caseId === c.id);
              return (
                <article key={c.id} className="lab-case">
                  <header className="lab-case__head">
                    <strong>{c.title}</strong>
                    <span className="lab-case__cite">{BENCH_CATEGORY_LABELS[c.category]}</span>
                  </header>
                  <p className="lab-case__desc" style={{ overflowWrap: "anywhere" }}>{c.question}</p>
                  {r ? (
                    <div className="lab-case__arms">
                      {(["raw", "compound"] as const).map((side) => (
                        <div key={side} className="lab-arm" data-pass={r[side].outcome === "right"}>
                          <div className="lab-arm__head num">
                            <span>
                              {OUTCOME_MARKS[r[side].outcome]} {SIDE_LABELS[side]}: {OUTCOME_LABELS[r[side].outcome]}
                            </span>
                            <span>{r[side].tokensUsed} tok · {(r[side].durationMs / 1000).toFixed(1)} s</span>
                          </div>
                          <p className="lab-arm__reason" style={{ overflowWrap: "anywhere" }}>{r[side].error ?? r[side].answer}</p>
                          {r[side].mechanismsUsed.length ? (
                            <div className="receipt-badges">
                              {r[side].mechanismsUsed.map((m) => (
                                <span key={m} className="pill">
                                  {m}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
