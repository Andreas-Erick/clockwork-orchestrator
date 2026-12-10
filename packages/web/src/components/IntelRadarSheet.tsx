import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  INTEL_TASK_LABELS,
  IntelTaskCategory,
  type EngineStatus,
  type IntelNewsCategory,
  type IntelRadarReport,
  type ProviderStatus,
} from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { formatRelative } from "../lib/format.ts";
import { useModalDialog } from "../lib/hooks.ts";
import { safeHref } from "../lib/safe-href.ts";

interface Props {
  readonly open: boolean;
  readonly autoScanOnOpen?: boolean | undefined;
  readonly status: EngineStatus | null;
  readonly engines: readonly ProviderStatus[] | null;
  readonly onPullOllamaModel: (tag: string) => void;
  readonly onClose: () => void;
}

const TASK_LIST: readonly IntelTaskCategory[] = IntelTaskCategory.options;

const TIER_LABEL = {
  official_release: "Official release",
  verified_benchmark: "Verified ranking",
  lab_registry: "Verified AI lab",
  research_primary: "Research paper",
} as const;

export function IntelRadarSheet({ open, autoScanOnOpen = true, status, engines, onPullOllamaModel, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [task, setTask] = useState<IntelTaskCategory>("overall");
  const [customQuery, setCustomQuery] = useState("");
  const [newsFilter, setNewsFilter] = useState<"all" | IntelNewsCategory>("all");
  const [report, setReport] = useState<IntelRadarReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [loadingCached, setLoadingCached] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pullingTag, setPullingTag] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const detectedVramGb = status?.gpu?.totalMb ? Math.round((status.gpu.totalMb / 1024) * 10) / 10 : null;

  const installedModelSet = useMemo(() => {
    const s = new Set<string>();
    for (const eng of engines ?? []) {
      for (const m of eng.models) {
        s.add(m.id.toLowerCase());
        const base = m.id.split(":")[0];
        if (base) s.add(base.toLowerCase());
      }
    }
    return s;
  }, [engines]);

  const ollamaReachable = useMemo(() => (engines ?? []).some((e) => e.id === "ollama" && e.reachable), [engines]);

  const runScan = useCallback(
    async (targetTask: IntelTaskCategory, targetQuery: string) => {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setScanning(true);
      setError(null);
      try {
        const trimmed = targetQuery.trim();
        const res = await api.scanIntel(
          {
            task: targetTask,
            ...(trimmed.length > 0 ? { customQuery: trimmed } : {}),
            ...(detectedVramGb ? { vramGb: detectedVramGb } : {}),
          },
          ac.signal,
        );
        setReport(res.report);
      } catch (err) {
        if (!ac.signal.aborted) {
          setError(err instanceof ApiError ? err.message : "Couldn't reach external intelligence feeds. Check your internet connection.");
        }
      } finally {
        if (abortRef.current === ac) {
          abortRef.current = null;
          setScanning(false);
        }
      }
    },
    [detectedVramGb],
  );

  // When opened via user button click, load cached snapshot and immediately trigger a fresh scan if none is fresh (<10 min)
  const hasAutoScannedRef = useRef(false);
  useEffect(() => {
    if (!open) {
      hasAutoScannedRef.current = false;
      return;
    }
    setLoadingCached(true);
    void api
      .intelLatest(task)
      .then((res) => {
        if (res.report) {
          setReport(res.report);
          const ageMs = Date.now() - Date.parse(res.report.scannedAt);
          if (autoScanOnOpen && !hasAutoScannedRef.current && ageMs > 10 * 60 * 1000) {
            hasAutoScannedRef.current = true;
            void runScan(task, customQuery);
          }
        } else if (autoScanOnOpen && !hasAutoScannedRef.current) {
          hasAutoScannedRef.current = true;
          void runScan(task, customQuery);
        }
      })
      .catch(() => {
        if (autoScanOnOpen && !hasAutoScannedRef.current) {
          hasAutoScannedRef.current = true;
          void runScan(task, customQuery);
        }
      })
      .finally(() => setLoadingCached(false));
  }, [open, task, autoScanOnOpen, customQuery, runScan]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const onSelectTask = (nextTask: IntelTaskCategory) => {
    setTask(nextTask);
    if (report) {
      // Refresh ranking for the newly chosen task with one click
      void runScan(nextTask, customQuery);
    }
  };

  const onSubmitForm = (e: FormEvent) => {
    e.preventDefault();
    void runScan(task, customQuery);
  };

  const filteredNews = useMemo(() => {
    if (!report) return [];
    if (newsFilter === "all") return report.developments;
    return report.developments.filter((d) => d.category === newsFilter);
  }, [report, newsFilter]);

  const taskMeta = INTEL_TASK_LABELS[task];

  return (
    <dialog ref={ref} className="sheet sheet--wide" aria-labelledby="intel-radar-title">
      <header className="sheet__head">
        <div>
          <h2 id="intel-radar-title" className="sheet__title">
            AI News &amp; Best Models
          </h2>
          <p
            className="panel-card__meta"
            style={{ margin: "var(--s-1) 0 0" }}
            title="Deterministic app-side research: Clockwork fetches the sources itself over read-only HTTPS; your local model is not used, so nothing here is hallucinated."
          >
            Checks official release pages and leaderboards on the internet. Your chats are never sent.
          </p>
        </div>
        <button type="button" className="btn btn--quiet icon-btn" aria-label="Close" onClick={onClose}>
          ✕
        </button>
      </header>

      <div className="sheet__body" style={{ display: "grid", gap: "var(--s-5)" }}>
        {/* 1-Click Scan Controls & Task X Selector */}
        <section className="hw-card" aria-label="Scan controls">
          <div className="hw-card__row">
            <div>
              <strong>Find the latest AI news and the best free model for what you want to do</strong>
              <p
                className="panel-card__meta"
                style={{ marginBlockStart: 4 }}
                title="Sources: official llama.cpp, Ollama and vLLM releases, Hugging Face Verified Labs, Aider's coding leaderboard and arXiv. VRAM fit is checked against your GPU."
              >
                Clockwork looks this up itself (your AI model isn&apos;t used) and checks which models fit{" "}
                {detectedVramGb ? `your graphics card (${detectedVramGb} GB)` : "your computer"}.
              </p>
            </div>
            <span className="pill pill--accent" title="0 local tokens · read-only HTTPS">
              Doesn&apos;t use your model · read-only
            </span>
          </div>

          {/* 8 Task Category Pills */}
          <div className="intel-tasks" role="group" aria-label="Task category">
            {TASK_LIST.map((t) => (
              <button
                key={t}
                type="button"
                className="intel-task-pill"
                aria-pressed={task === t}
                onClick={() => onSelectTask(t)}
              >
                {INTEL_TASK_LABELS[t].label}
              </button>
            ))}
          </div>

          {/* Custom Task X Query + Scan Now Button */}
          <form className="intel-search-bar" onSubmit={onSubmitForm}>
            <input
              type="text"
              placeholder='Optional: what do you want to use it for? e.g. "German translation"'
              value={customQuery}
              onChange={(e) => setCustomQuery(e.target.value)}
              maxLength={120}
              aria-label="What do you want to use it for? (optional)"
            />
            <button type="submit" className="btn btn--primary" disabled={scanning}>
              {scanning ? "Checking sources…" : report ? "↻ Check again" : "Check now"}
            </button>
          </form>

          <div className="panel-card__meta" style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "var(--s-2)" }}>
            <span>
              <strong>{taskMeta.label}:</strong> {taskMeta.subtitle}{" "}
              <span className="num" title="Benchmarks used for this ranking">
                ({taskMeta.benchmarks})
              </span>
            </span>
            {report ? (
              <span className="num">
                Last checked {formatRelative(report.scannedAt)}
                {report.customQuery ? ` · for: “${report.customQuery}”` : ""}
              </span>
            ) : loadingCached ? (
              <span>Loading the last results…</span>
            ) : null}
          </div>
        </section>

        {error ? (
          <div className="turn__error" role="alert">
            <p>{error}</p>
            <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        ) : null}

        {!report && scanning ? (
          <section className="panel-card" role="status" aria-busy="true" style={{ textAlign: "center", paddingBlock: "var(--s-8)" }}>
            <div className="panel-card__big">Checking 9 trusted sources…</div>
            <p className="panel-card__meta" title="Engine releases, benchmark leaderboards and verified-lab checkpoints.">
              Official release pages, model rankings and new models from well-known AI labs.
            </p>
          </section>
        ) : null}

        {!report && !scanning ? (
          <section className="panel-card" style={{ textAlign: "center", paddingBlock: "var(--s-8)" }}>
            <div className="panel-card__big">Ready to check 9 trusted sources</div>
            <p className="panel-card__meta" style={{ maxInlineSize: "58ch", marginInline: "auto" }}>
              Clockwork only goes online when you ask it to. Click <strong>Check now</strong> to get the latest AI news and model rankings.
            </p>
            <div style={{ justifySelf: "center", marginBlockStart: "var(--s-2)" }}>
              <button type="button" className="btn" onClick={() => void runScan(task, customQuery)}>
                Check now
              </button>
            </div>
          </section>
        ) : null}

        {report ? (
          <>
            {/* Section 1: Best Open-Weight Models for Task X */}
            <section style={{ display: "grid", gap: "var(--s-3)" }} aria-labelledby="intel-best-models">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "var(--s-2)" }}>
                <h3 id="intel-best-models" style={{ margin: 0, fontSize: "var(--fs-title)" }}>
                  Best free models right now — {INTEL_TASK_LABELS[report.task].label}
                  {report.customQuery ? ` (“${report.customQuery}”)` : ""}
                </h3>
                {report.detectedVramGb ? (
                  <span className="pill" title={`Fitted to ${report.detectedVramGb} GB VRAM`}>
                    Sized for your {report.detectedVramGb} GB graphics card
                  </span>
                ) : null}
              </div>

              <div className="intel-rec-grid">
                {report.recommendations.map((rec) => {
                  const href = safeHref(rec.url);
                  const isInstalled =
                    rec.ollamaTag !== null &&
                    (installedModelSet.has(rec.ollamaTag.toLowerCase()) ||
                      installedModelSet.has(rec.ollamaTag.split(":")[0]!.toLowerCase()));

                  return (
                    <article
                      key={rec.id}
                      className="intel-rec-card"
                      data-live={rec.isLiveDiscovered ? "true" : "false"}
                      data-fits={rec.fitsDetectedGpu ? "true" : "false"}
                    >
                      <div className="intel-rec-card__head">
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--s-2)", flexWrap: "wrap" }}>
                          <span className="intel-rank">#{rec.rank}</span>
                          <strong>
                            {href ? (
                              <a href={href} target="_blank" rel="noopener noreferrer">
                                {rec.modelName} ↗
                              </a>
                            ) : (
                              rec.modelName
                            )}
                          </strong>
                        </div>
                        <div style={{ display: "flex", gap: "var(--s-1)", flexWrap: "wrap" }}>
                          {rec.isLiveDiscovered ? (
                            <span className="pill pill--accent" title="Live-discovered in this check">
                              New
                            </span>
                          ) : (
                            <span className="pill" title="Verified benchmark leader">
                              Proven leader
                            </span>
                          )}
                          {rec.vramRequiredGb !== null ? (
                            <span className={rec.fitsDetectedGpu ? "pill pill--ok" : "pill pill--warn"} title={`Needs about ${rec.vramRequiredGb} GB of VRAM`}>
                              {rec.fitsDetectedGpu ? `Fits your PC (~${rec.vramRequiredGb} GB)` : `Too big? Needs ~${rec.vramRequiredGb} GB`}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="intel-rec-card__bench">{rec.benchmarkSummary}</div>
                      <p className="intel-rec-card__why">{rec.whyBestForTask}</p>

                      <div className="intel-rec-card__foot">
                        <span className="panel-card__meta">
                          {rec.creator} · <code>{rec.license}</code> · {rec.updatedAt}
                        </span>
                        {isInstalled ? (
                          <span className="pill pill--ok">Installed ✓</span>
                        ) : rec.ollamaTag && ollamaReachable && rec.fitsDetectedGpu ? (
                          <button
                            type="button"
                            className="btn"
                            style={{ minBlockSize: 32, paddingInline: "var(--s-2)", fontSize: 12 }}
                            title={rec.ollamaTag}
                            disabled={pullingTag === rec.ollamaTag}
                            onClick={() => {
                              setPullingTag(rec.ollamaTag);
                              onPullOllamaModel(rec.ollamaTag!);
                            }}
                          >
                            {pullingTag === rec.ollamaTag ? "Queued ↓" : "↓ Download"}
                          </button>
                        ) : rec.ollamaTag ? (
                          <code style={{ fontSize: 11.5, overflowWrap: "anywhere", minInlineSize: 0 }}>ollama pull {rec.ollamaTag}</code>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>

            {/* Section 2: Live Empirical Coding Leaderboard (Aider Polyglot) */}
            {report.leaderboard.length > 0 && (report.task === "coding" || report.task === "overall" || report.task === "tool_use") ? (
              <section style={{ display: "grid", gap: "var(--s-2)" }} aria-labelledby="intel-lb-title">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap" }}>
                  <h3 id="intel-lb-title" style={{ margin: 0, fontSize: 16 }}>
                    <span title="Aider Polyglot leaderboard">Coding ranking</span>
                  </h3>
                  <span className="panel-card__meta">Free models compared with the best paid cloud models</span>
                </div>
                <div className="intel-lb">
                  {report.leaderboard.slice(0, 8).map((entry) => {
                    const href = safeHref(entry.url);
                    return (
                      <div key={`${entry.model}-${entry.score}`} className="intel-lb__row" data-open={entry.openWeight ? "true" : "false"}>
                        <span className={entry.openWeight ? "pill pill--ok" : "pill"} title={entry.openWeight ? "Open-weight model" : "Closed model, API only"}>
                          {entry.openWeight ? "Free to download" : "Paid cloud only"}
                        </span>
                        <strong className="intel-lb__model">
                          {href ? (
                            <a href={href} target="_blank" rel="noopener noreferrer">
                              {entry.model}
                            </a>
                          ) : (
                            entry.model
                          )}
                        </strong>
                        <span className="panel-card__meta">{entry.creator}</span>
                        <span className="num intel-lb__score">{entry.score}</span>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}

            {/* Section 3: Newest Local AI Developments Stream */}
            <section style={{ display: "grid", gap: "var(--s-3)" }} aria-labelledby="intel-news-title">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "var(--s-2)" }}>
                <h3 id="intel-news-title" style={{ margin: 0, fontSize: "var(--fs-title)" }}>
                  Latest news ({filteredNews.length})
                </h3>
                <div className="mode-switch" role="group" aria-label="Filter developments">
                  <button type="button" aria-pressed={newsFilter === "all"} onClick={() => setNewsFilter("all")}>
                    All
                  </button>
                  <button type="button" aria-pressed={newsFilter === "engine"} onClick={() => setNewsFilter("engine")}>
                    Engines
                  </button>
                  <button type="button" aria-pressed={newsFilter === "model_release"} onClick={() => setNewsFilter("model_release")}>
                    Models
                  </button>
                  <button type="button" aria-pressed={newsFilter === "research"} onClick={() => setNewsFilter("research")}>
                    Research
                  </button>
                  <button type="button" aria-pressed={newsFilter === "benchmark"} onClick={() => setNewsFilter("benchmark")}>
                    Benchmarks
                  </button>
                </div>
              </div>

              {filteredNews.length === 0 ? (
                <p className="panel-card__meta">Nothing in this category from the last check.</p>
              ) : (
                <div className="intel-news-list">
                  {filteredNews.map((item) => {
                    const href = safeHref(item.url);
                    return (
                      <article key={item.id} className="intel-news-item">
                        <div className="intel-news-item__meta">
                          <span className="pill">{item.sourceName}</span>
                          <span className="panel-card__meta">{TIER_LABEL[item.sourceTier]}</span>
                          {item.metrics ? <span className="pill pill--accent">{item.metrics}</span> : null}
                          <time className="panel-card__meta num" style={{ marginInlineStart: "auto" }} dateTime={item.publishedAt}>
                            {formatRelative(item.publishedAt)}
                          </time>
                        </div>
                        <h4 className="intel-news-item__title">
                          {href ? (
                            <a href={href} target="_blank" rel="noopener noreferrer">
                              {item.title} ↗
                            </a>
                          ) : (
                            item.title
                          )}
                        </h4>
                        <p className="intel-news-item__summary">{item.summary}</p>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Section 4: Glass-Box Trusted Sources Provenance Audit */}
            <footer className="intel-sources" aria-label="Trusted sources queried">
              <div className="ledger__eyebrow" title="Trusted primary sources audited">
                Sources checked
              </div>
              <div className="intel-sources__badges">
                {report.sources.map((src) => {
                  const href = safeHref(src.url);
                  return (
                    <span
                      key={src.id}
                      className={src.status === "ok" ? "pill pill--ok" : "pill pill--warn"}
                      title={src.error ? `${src.label}: ${src.error}` : `${src.label}: ${src.itemCount} items parsed`}
                    >
                      {src.status === "ok" ? "✓" : "⚠"}{" "}
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "none" }}>
                          {src.label}
                        </a>
                      ) : (
                        src.label
                      )}{" "}
                      ({src.itemCount})
                    </span>
                  );
                })}
              </div>
            </footer>
          </>
        ) : null}
      </div>
    </dialog>
  );
}
