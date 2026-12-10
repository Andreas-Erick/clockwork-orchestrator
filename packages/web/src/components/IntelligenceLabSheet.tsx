import { useEffect, useRef, useState } from "react";
import type { BenchCaseInfo, BenchCaseResult, BenchRunSummary, ProviderId } from "@co/core";
import { ApiError, api, streamBenchRun } from "../api/client.ts";
import { useModalDialog } from "../lib/hooks.ts";

interface Props {
  readonly open: boolean;
  readonly selection: { provider: ProviderId; model: string } | null;
  readonly onClose: () => void;
}

export function IntelligenceLabSheet({ open, selection, onClose }: Props) {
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

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="lab-title" style={{ inlineSize: "min(860px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="lab-title">Test my model</h2>
              <p
                style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-small)", color: "var(--ink-2)" }}
                title="A/B test: the same local checkpoint runs 6 sealed, deterministic challenges once as an ordinary single-pass chat wrapper and once through Clockwork's compound AI pipeline."
              >
                Does Clockwork make your model smarter? Run the same questions with and without it.
              </p>
            </div>
            <div style={{ display: "flex", gap: "var(--s-2)" }}>
              {running ? (
                <button type="button" className="btn" onClick={stopBench}>
                  Stop
                </button>
              ) : (
                <button type="button" className="btn btn--primary" disabled={!selection} title={selection?.model} onClick={() => void startBench()}>
                  {selection ? `Run the test on ${selection.model}` : "Choose a model first"}
                </button>
              )}
              <button type="button" className="btn btn--quiet" onClick={onClose}>
                Close
              </button>
            </div>
          </div>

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

          {summary ? (
            <section className="lab-scorecard" aria-label="Test summary">
              <div className="lab-stat">
                <span className="lab-stat__label" title="Ordinary single-pass chat (raw baseline)">Model alone</span>
                <span className="lab-stat__value num">
                  {summary.rawAccuracyPct}% <small>({summary.rawPassed}/{summary.totalCases})</small>
                </span>
                <span className="lab-stat__meta num">{summary.rawTotalTokens.toLocaleString()} tok · {(summary.rawTotalDurationMs / 1000).toFixed(1)} s</span>
              </div>
              <div className="lab-stat lab-stat--highlight">
                <span className="lab-stat__label" title="Clockwork compound AI pipeline">Model + Clockwork</span>
                <span className="lab-stat__value num">
                  {summary.compoundAccuracyPct}% <small>({summary.compoundPassed}/{summary.totalCases})</small>
                </span>
                <span className="lab-stat__meta num">{summary.compoundTotalTokens.toLocaleString()} tok · {(summary.compoundTotalDurationMs / 1000).toFixed(1)} s</span>
              </div>
              <div className="lab-stat">
                <span className="lab-stat__label" title="Accuracy gain with the same model weights">Improvement</span>
                <span className="lab-stat__value num" style={{ color: summary.accuracyDeltaPct >= 0 ? "var(--ok)" : "var(--warn)" }}>
                  {summary.accuracyDeltaPct >= 0 ? `+${summary.accuracyDeltaPct}%` : `${summary.accuracyDeltaPct}%`}
                </span>
                <span className="lab-stat__meta num">100% offline · {summary.model}</span>
              </div>
            </section>
          ) : null}

          <div className="lab-cases">
            {cases.map((c) => {
              const r = results.find((x) => x.caseId === c.id);
              return (
                <article key={c.id} className="lab-case">
                  <header className="lab-case__head">
                    <strong>{c.title}</strong>
                    <span className="lab-case__cite">{c.researchCitation}</span>
                  </header>
                  <p className="lab-case__desc">{c.description}</p>
                  {r ? (
                    <div className="lab-case__arms">
                      <div className="lab-arm" data-pass={r.raw.passed}>
                        <div className="lab-arm__head num">
                          <span title="Raw baseline">{r.raw.passed ? "✓" : "✕"} Model alone</span>
                          <span>{r.raw.tokensUsed} tok · {(r.raw.durationMs / 1000).toFixed(1)} s</span>
                        </div>
                        <p className="lab-arm__reason">{r.raw.reason}</p>
                      </div>
                      <div className="lab-arm" data-pass={r.compound.passed}>
                        <div className="lab-arm__head num">
                          <span title="Clockwork compound pipeline">{r.compound.passed ? "✓" : "✕"} Model + Clockwork</span>
                          <span>{r.compound.tokensUsed} tok · {(r.compound.durationMs / 1000).toFixed(1)} s</span>
                        </div>
                        <p className="lab-arm__reason">{r.compound.reason}</p>
                        <div className="receipt-badges">
                          {r.compound.mechanismsUsed.map((m) => (
                            <span key={m} className="pill">
                              {m}
                            </span>
                          ))}
                        </div>
                      </div>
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
