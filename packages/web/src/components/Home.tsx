import { useEffect, useState } from "react";
import type { ReviewRun, Conversation, Download, EngineStatus, ModelInfo, ProviderStatus, TaskSummary } from "@co/core";
import { estimateLoadMs } from "@co/core";
import { formatBytes, formatGb, formatRelative, formatSeconds, modKey } from "../lib/format.ts";
import { OLLAMA_DOWNLOAD_URL, type CatalogRec, type SetupStage } from "../lib/onboarding.ts";
import { TASK_ICON, sortTasks, taskLine } from "../lib/task-list.ts";
import { desktop, type BackgroundSettings } from "../desktop-bridge.ts";
import { reviewLine } from "../lib/review-view.ts";
import { hotkeyKeys } from "../lib/summon.ts";
import { downloadLine } from "./DownloadPanel.tsx";
import { Mark } from "./Mark.tsx";

/** What a starter sets up before its prompt is usable (a file, the academic style, a Gmail connection), or the screen it opens. */
export type StarterPrep = "pick-file" | "academic" | "gmail" | "research" | "editor" | "schedule";

export const INBOX_TASK = "Go through my unread email from the last 3 days, label what needs a reply, and draft short replies to those.";

const STARTERS: readonly { mode: "chat" | "delegate"; label: string; text: string; hint?: string; prepare?: StarterPrep }[] = [
  { mode: "chat", label: "Chat · Summarise a PDF", text: "Summarise this PDF in 5 bullet points, with page numbers.", hint: "Opens your files so you can pick a PDF", prepare: "pick-file" },
  { mode: "delegate", label: "Task · Sort my inbox", text: INBOX_TASK, hint: "Drafts only: you send them yourself from Gmail. Connect Gmail first if you haven't.", prepare: "gmail" },
  { mode: "chat", label: "Chat · Citations from my PDFs", text: "Write a short related-work paragraph about [your topic], citing the attached papers.", hint: "Cites only the PDFs you attach, as [1], [2]", prepare: "academic" },
  { mode: "chat", label: "Research · Report with sources", text: "Ask a question and get a report that names its sources.", hint: "Reads your folder and, if you choose, the web. You approve each search", prepare: "research" },
  { mode: "chat", label: "Edit · Improve my text", text: "Paste an email or essay and get suggested changes, each with a reason.", hint: "Nothing changes until you accept it", prepare: "editor" },
  { mode: "delegate", label: "Task · Every weekday morning", text: "Have a task start on its own, for example sorting your inbox at 08:00.", hint: "Runs also with the window closed. Nothing changes without your OK", prepare: "schedule" },
];

interface Props {
  readonly selection: { provider: string; model: string; info: ModelInfo } | null;
  readonly status: EngineStatus | null;
  readonly conversations: readonly Conversation[];
  /** True until the first engine scan / conversation list arrives: show "checking", not a false "none". */
  readonly enginesLoading?: boolean;
  readonly conversationsLoading?: boolean;
  readonly runs: readonly TaskSummary[];
  /** Scheduled runs whose email changes wait for the user, newest first. */
  readonly review: readonly ReviewRun[];
  readonly onOpenReview: () => void;
  readonly blockedReason: string | null;
  /** First-run progress; anything but "ready" shows the Get started checklist. */
  readonly stage: SetupStage;
  readonly engines: readonly ProviderStatus[] | null;
  readonly recommended: CatalogRec | null;
  /** A smaller model to start with when the recommendation is a long download. */
  readonly quickStart: CatalogRec | null;
  readonly activeDownload: Download | null;
  /** The newest download, when it stopped before it finished. */
  readonly stoppedDownload: Download | null;
  /** The engine that can download models from here, or null when the running one can't. */
  readonly canDownloadHere: boolean;
  readonly scanning: boolean;
  readonly startingEngine: boolean;
  readonly setupError: string | null;
  readonly onStartEngine: (id: ProviderStatus["id"]) => void;
  readonly onDownloadModel: (id: string) => void;
  readonly onRescan: () => void;
  readonly onSayHello: () => void;
  readonly onStarter: (mode: "chat" | "delegate", text: string, prepare?: StarterPrep) => void;
  readonly onOpenConversation: (id: Conversation["id"]) => void;
  readonly onOpenRun: (id: string) => void;
  readonly onChooseModel: () => void;
  readonly onDownload: () => void;
  readonly onOpenEngines: () => void;
  readonly onOpenHistory: () => void;
  readonly onOpenLab: () => void;
  readonly onOpenAtelier: () => void;
  readonly onOpenIntel: () => void;
}

export function Home(p: Props) {
  const gpu = p.status?.gpu ?? null;
  const resident = p.selection ? (p.status?.resident.some((r) => r.provider === p.selection?.provider && r.model === p.selection.model) ?? false) : false;
  const fraction = gpu ? Math.min(1, gpu.usedMb / gpu.totalMb) : 0;

  const ready = p.stage === "ready";
  return (
    <div className="home">
      <header className="home__hero">
        <Mark className="home__mark" />
        <div>
          <h1>A private AI assistant that runs on your own PC.</h1>
          <p>
            Ask questions, summarise PDFs, write with citations, or hand it a task. Your chats are saved automatically on this PC. It goes
            online only for things you turn on: once you connect Gmail it can search and read your mail, but drafts, label changes and web searches always
            ask you first.
          </p>
        </div>
      </header>

      {p.review.length > 0 ? (
        <section className="notice notice--review" aria-label="Ready for you">
          <div>
            {p.review.slice(0, 3).map((r) => (
              <p key={r.task.id}>{reviewLine(r, new Date())}</p>
            ))}
            {p.review.length > 3 ? <p>And {p.review.length - 3} more.</p> : null}
          </div>
          <button type="button" className="btn btn--primary" onClick={p.onOpenReview}>
            Review
          </button>
        </section>
      ) : null}

      {ready || p.stage === "checking" ? null : <GetStarted {...p} />}

      {ready ? (
        <section className="home__starters" aria-label="Try one of these">
          {STARTERS.map((s) => (
            <button key={s.text} type="button" className="starter" onClick={() => p.onStarter(s.mode, s.text, s.prepare)}>
              <span className="starter__mode">{s.label}</span>
              <span className="starter__text">{s.text}</span>
              {s.hint ? <span className="starter__hint">{s.hint}</span> : null}
            </button>
          ))}
        </section>
      ) : null}

      <div className="home__grid">
        <section className="panel-card" aria-labelledby="home-engine">
          <h2 id="home-engine" className="panel-card__title">
            Your AI model
          </h2>
          {p.selection ? (
            <>
              <div className="panel-card__big">{p.selection.model}</div>
              <p className="panel-card__meta num">
                {p.selection.info.remote
                  ? "Runs on Ollama's servers: what you type leaves this PC, and it can't use files, folders or email"
                  : resident
                  ? "Ready, loaded on your graphics card"
                  : p.selection.provider === "ollama"
                    ? `${formatBytes(p.selection.info.sizeBytes)} · the first reply takes ~${formatSeconds(estimateLoadMs(p.selection.info.sizeBytes))} longer while it loads`
                    : `Running in ${p.selection.provider}`}
                {p.selection.info.rulerEffectiveCtx ? (
                  <span title={`Reliable context (RULER): ${p.selection.info.rulerEffectiveCtx} tokens`}> · remembers ~{Math.round((p.selection.info.rulerEffectiveCtx * 0.75) / 1000)}K words of a chat reliably</span>
                ) : null}
              </p>
            </>
          ) : (
            <p className="panel-card__meta" aria-busy={p.enginesLoading ? true : undefined}>
              {p.enginesLoading ? "Checking for AI engines on this PC…" : "No model chosen yet: follow the steps above."}
            </p>
          )}
          {gpu ? (
            <div className="panel-card__gpu">
              <span className="vram" role="meter" aria-label="Graphics card memory in use" aria-valuemin={0} aria-valuemax={gpu.totalMb} aria-valuenow={gpu.usedMb}>
                <span style={{ transform: `scaleX(${fraction})` }} />
              </span>
              <span className="num">
                {formatGb(gpu.usedMb)} / {formatGb(gpu.totalMb)} GB
                {gpu.temperatureC !== undefined ? ` · ${Math.round(gpu.temperatureC)} °C` : ""}
              </span>
            </div>
          ) : null}
          <div className="panel-card__actions">
            {p.selection ? (
              <>
                <button type="button" className="btn" onClick={p.onChooseModel}>
                  Change model
                </button>
                <button type="button" className="btn" onClick={p.onOpenLab} title="Same questions with and without Clockwork, side by side">
                  Test my model
                </button>
                <button type="button" className="btn" onClick={p.onOpenAtelier} title="Watch the AI work in a 3D office">
                  3D office view
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn" onClick={p.onOpenEngines}>
                  Models &amp; engines
                </button>
              </>
            )}
            <button type="button" className="btn" onClick={p.onOpenIntel} title="Checks official sources on the internet; your chats are never sent">
              AI news (online)
            </button>
            {p.selection ? (
              <button type="button" className="btn btn--quiet" onClick={p.onDownload}>
                More models
              </button>
            ) : null}
          </div>
        </section>

        <section className="panel-card" aria-labelledby="home-recent">
          <h2 id="home-recent" className="panel-card__title">
            Recent chats
          </h2>
          {p.conversations.length === 0 ? (
            <p className="panel-card__meta">
              {p.conversationsLoading
                ? "Loading chats…"
                : "Your chats are saved on this PC and show up here, each with a note on how the answer was made."}
            </p>
          ) : (
            <ul className="panel-card__list">
              {p.conversations.slice(0, 5).map((c) => (
                <li key={c.id}>
                  <button type="button" className="panel-card__row" onClick={() => p.onOpenConversation(c.id)}>
                    <span className="panel-card__row-title">{c.title}</span>
                    <time className="panel-card__row-meta" dateTime={c.updatedAt}>
                      {formatRelative(c.updatedAt)}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {p.conversations.length > 5 ? (
            <button type="button" className="btn btn--quiet panel-card__more" onClick={p.onOpenHistory}>
              All chats <kbd>{modKey}</kbd>
              <kbd>B</kbd>
            </button>
          ) : null}
          {p.conversations.length > 0 ? <p className="panel-card__meta">Saved automatically on this PC · never uploaded</p> : null}
        </section>

        <section className="panel-card" aria-labelledby="home-runs">
          <h2 id="home-runs" className="panel-card__title">
            Recent tasks
          </h2>
          {p.runs.length === 0 ? (
            <p className="panel-card__meta">
              No tasks yet. Under <strong>Options</strong>, tick “Do this as a task” to let the AI work on files in a folder you choose. It asks before each change,
              and you can put changed files back afterwards.
            </p>
          ) : (
            <ul className="panel-card__list">
              {sortTasks(p.runs).slice(0, 5).map((r) => (
                <li key={r.id}>
                  <button type="button" className="panel-card__row" onClick={() => p.onOpenRun(r.id)}>
                    <span className="panel-card__row-icon" data-state={r.state} aria-hidden="true">
                      {TASK_ICON[r.state]}
                    </span>
                    <span className="panel-card__row-title">{r.goal}</span>
                    <span className="panel-card__row-meta">{taskLine(r)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <p className="home__keys">
        <span>
          <kbd>{modKey}</kbd> <kbd>K</kbd> find any action
        </span>
        <span>
          <kbd>{modKey}</kbd> <kbd>B</kbd> your chats
        </span>
        <span>
          <kbd>Esc</kbd> stop a reply
        </span>
        <QuickOpen />
      </p>
    </div>
  );
}

/** The shortcut that opens the desktop app from any program. Choosing another shows itself when this one is taken. */
function QuickOpen() {
  const [settings, setSettings] = useState<BackgroundSettings | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => void desktop?.getBackground().then(setSettings), []);
  if (!desktop || !settings) return null;
  const pick = (hotkey: string) => void desktop?.setBackground({ hotkey }).then((next) => next && setSettings(next));
  return (
    <span>
      {hotkeyKeys(settings.hotkey).map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}{" "}
      {settings.hotkeyWorks ? "open Clockwork from anywhere" : "is taken by another program."}{" "}
      {choosing || !settings.hotkeyWorks ? (
        <select aria-label="Shortcut that opens Clockwork" value={settings.hotkey} onChange={(e) => pick(e.target.value)}>
          {settings.hotkeys.map((h) => (
            <option key={h} value={h}>
              {hotkeyKeys(h).join(" + ")}
            </option>
          ))}
        </select>
      ) : (
        <button type="button" className="btn btn--quiet home__change" onClick={() => setChoosing(true)}>
          Change
        </button>
      )}
    </span>
  );
}

/** Three self-ticking steps from an empty PC to a first answer. Uses only state the Desk already has. */
function GetStarted(p: Props) {
  const engineUp = p.stage !== "no_engine";
  const startable = (p.engines ?? []).filter((e) => !e.reachable && e.canStart);
  const rec = p.recommended;
  const dl = p.activeDownload;
  const runningEngine = (p.engines ?? []).find((e) => e.reachable)?.label ?? "Your AI engine";
  const fraction = dl?.totalBytes ? dl.completedBytes / dl.totalBytes : 0;
  return (
    <section className="panel-card setup" aria-labelledby="setup-title">
      <h2 id="setup-title" className="panel-card__title">
        Get started · three steps, once
      </h2>
      <ol className="setup__steps">
        <li className="setup__step" data-done={engineUp} aria-current={!engineUp ? "step" : undefined}>
          <span className="setup__num" aria-hidden="true">{engineUp ? "✓" : "1"}</span>
          <div className="setup__body">
            <strong>{startable.length > 0 && !engineUp ? "Start the AI engine" : "Install the free AI engine"}</strong>
            {engineUp ? (
              <p className="panel-card__meta">Found and running.</p>
            ) : (
              <>
                <p className="panel-card__meta">
                  {startable.length > 0
                    ? "It's installed on this PC but not running yet. One click starts it."
                    : "Clockwork uses a free helper app called Ollama to run AI models on your PC. Install it and open it once; this page notices it by itself."}
                </p>
                <div className="panel-card__actions">
                  {startable.length > 0 ? (
                    startable.map((e, i) => (
                      <button key={e.id} type="button" className={i === 0 ? "btn btn--primary" : "btn"} disabled={p.startingEngine} onClick={() => p.onStartEngine(e.id)}>
                        {p.startingEngine ? `Starting ${e.label}…` : `Start ${e.label}`}
                      </button>
                    ))
                  ) : (
                    <a className="btn btn--primary" href={OLLAMA_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener">
                      Download Ollama (free)
                    </a>
                  )}
                  <button type="button" className="btn btn--quiet" onClick={p.onOpenEngines}>
                    {startable.length > 0 ? "Other engines…" : "I use LM Studio, llama.cpp or vLLM"}
                  </button>
                </div>
                <p className="panel-card__meta setup__waiting" role="status">
                  Checking for it every few seconds…
                </p>
              </>
            )}
          </div>
        </li>
        <li className="setup__step" data-done={p.stage === "ready"} aria-current={engineUp ? "step" : undefined}>
          <span className="setup__num" aria-hidden="true">2</span>
          <div className="setup__body">
            <strong>Download an AI model</strong>
            {dl ? (
              <>
                <p className="panel-card__meta num" role="status">
                  {dl.model}: {downloadLine(dl)}
                </p>
                <span className="vram downloads__bar" role="progressbar" aria-label={`Downloading ${dl.model}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
                  <span style={{ transform: `scaleX(${fraction})` }} />
                </span>
                <p className="panel-card__meta">You can leave this page open; it continues in the background and tells you when it's ready.</p>
              </>
            ) : engineUp && !p.canDownloadHere ? (
              <>
                <p className="panel-card__meta">
                  {runningEngine} is running but has no chat model yet. Download one in {runningEngine}, then press Check again.
                </p>
                <div className="panel-card__actions">
                  <button type="button" className="btn btn--primary" disabled={p.scanning} onClick={p.onRescan}>
                    {p.scanning ? "Checking…" : "Check again"}
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={p.onOpenEngines}>
                    Use a different engine…
                  </button>
                </div>
              </>
            ) : engineUp && p.stoppedDownload ? (
              <>
                <p className="field__error" role="alert">
                  {p.stoppedDownload.status === "failed" ? `The download of ${p.stoppedDownload.model} stopped: ${p.stoppedDownload.error ?? "no reason was given."}` : `You cancelled the download of ${p.stoppedDownload.model}.`}
                </p>
                <p className="panel-card__meta">Resuming usually continues where it stopped.</p>
                <div className="panel-card__actions">
                  <button type="button" className="btn btn--primary" onClick={() => p.stoppedDownload && p.onDownloadModel(p.stoppedDownload.model)}>
                    Resume download
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={p.onDownload}>
                    See other models
                  </button>
                </div>
              </>
            ) : engineUp && rec ? (
              <>
                <p className="panel-card__meta">
                  Recommended for {p.status?.gpu ? `your ${p.status.gpu.name}` : "your PC"}: <strong>{rec.entry.title}</strong> ({rec.entry.sizeGb.toFixed(1)} GB, a
                  one-time download).
                </p>
                <div className="panel-card__actions">
                  <button type="button" className="btn btn--primary" onClick={() => p.onDownloadModel(rec.entry.id)}>
                    Download {rec.entry.title}
                  </button>
                  {p.quickStart ? (
                    <button type="button" className="btn" title="Smaller and quicker, but it makes more mistakes in long documents. You can add the bigger one later." onClick={() => p.quickStart && p.onDownloadModel(p.quickStart.entry.id)}>
                      Start sooner: {p.quickStart.entry.title} ({p.quickStart.entry.sizeGb.toFixed(1)} GB)
                    </button>
                  ) : null}
                  <button type="button" className="btn btn--quiet" onClick={p.onDownload}>
                    See other models
                  </button>
                </div>
              </>
            ) : (
              <p className="panel-card__meta">{engineUp ? "Pick one in Models & engines." : "Next, after the engine is running."}</p>
            )}
            {p.setupError ? (
              <p className="field__error" role="alert">
                {p.setupError}
              </p>
            ) : null}
          </div>
        </li>
        <li className="setup__step">
          <span className="setup__num" aria-hidden="true">3</span>
          <div className="setup__body">
            <strong>Say hello</strong>
            <p className="panel-card__meta">Then just type your question below. You can try that now: it sends as soon as the model is ready.</p>
            <div className="panel-card__actions">
              <button type="button" className="btn" onClick={p.onSayHello}>
                Write a first message
              </button>
            </div>
          </div>
        </li>
      </ol>
    </section>
  );
}
