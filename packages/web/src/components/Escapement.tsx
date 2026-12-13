import type { Download, EngineStatus } from "@co/core";
import { formatGb, formatSeconds, modKey } from "../lib/format.ts";
import { useNow } from "../lib/hooks.ts";
import type { LayoutMode } from "../state/prefs.ts";
import { Mark } from "./Mark.tsx";

export interface Selection {
  readonly provider: string;
  readonly model: string;
}

interface Props {
  readonly status: EngineStatus | null;
  readonly connected: boolean;
  readonly selection: Selection | null;
  readonly engineReachable: boolean;
  /** The first engine scan hasn't answered yet. */
  readonly enginesLoading?: boolean;
  readonly warningCount: number;
  readonly layout: LayoutMode;
  readonly onLayoutChange: (mode: LayoutMode) => void;
  readonly onOpenModels: () => void;
  readonly onOpenDeck: () => void;
  readonly onOpenEngines: () => void;
  readonly onOpenHistory: () => void;
  readonly onOpenApprovals: () => void;
  readonly onOpenLab: () => void;
  readonly onOpenIntel: () => void;
  readonly onOpenBench: () => void;
  readonly onOpenWriting: () => void;
  readonly onOpenResearch: () => void;
  readonly onOpenEditor: () => void;
  readonly onOpenWorkspaces: () => void;
  readonly onOpenConnections: () => void;
  /** Opens the latest task (or Delegate mode when there is none). */
  readonly onOpenTasks: () => void;
  /** Tasks still running or waiting on the user. */
  readonly liveTaskCount: number;
  readonly downloads: readonly Download[];
}

const HIGH_PRESSURE = 0.9;

export function Escapement({
  status,
  connected,
  selection,
  engineReachable,
  enginesLoading = false,
  warningCount,
  layout,
  onLayoutChange,
  onOpenModels,
  onOpenDeck,
  onOpenEngines,
  onOpenHistory,
  onOpenApprovals,
  onOpenLab,
  onOpenIntel,
  onOpenBench,
  onOpenWriting,
  onOpenResearch,
  onOpenEditor,
  onOpenWorkspaces,
  onOpenConnections,
  onOpenTasks,
  liveTaskCount,
  downloads,
}: Props) {
  const activeDownloads = downloads.filter((d) => d.finishedAt === null);
  const dlTotal = activeDownloads.reduce((s, d) => s + (d.totalBytes ?? 0), 0);
  const dlDone = activeDownloads.reduce((s, d) => s + d.completedBytes, 0);
  const swap = status?.swap ?? null;
  const now = useNow(swap !== null, 200);
  const resident = status?.resident ?? [];
  const isResident = selection ? resident.some((r) => r.provider === selection.provider && r.model === selection.model) : false;
  const busy = status?.activeRequest !== null && status?.activeRequest !== undefined;
  const dotState = enginesLoading && connected ? "idle" : !engineReachable || !connected ? "offline" : busy ? "busy" : isResident ? "resident" : "idle";
  const gpu = status?.gpu ?? null;
  const fraction = gpu ? Math.min(1, gpu.usedMb / gpu.totalMb) : 0;
  const swapProgress = swap ? Math.min(0.95, (now - Date.parse(swap.startedAt)) / Math.max(1, swap.estMs)) : 0;
  const spillover = status?.coTenancy?.spilloverDetected ?? false;

  const chipLabel = swap ? `→ ${swap.to}` : (selection?.model ?? (enginesLoading ? "Checking engines…" : engineReachable ? "Choose a model" : "Set up AI"));
  const chipStatus = !connected
    ? "server disconnected"
    : enginesLoading
      ? "checking engines"
      : !engineReachable
      ? "engine offline"
      : swap
        ? `loading, about ${formatSeconds(Math.max(0, swap.estMs - (now - Date.parse(swap.startedAt))))} left`
        : busy
          ? "generating"
          : isResident
            ? "loaded in GPU memory"
            : "not loaded yet";

  const gpuTitleParts = gpu ? [gpu.name] : [];
  if (gpu?.temperatureC !== undefined) gpuTitleParts.push(`${Math.round(gpu.temperatureC)} °C`);
  if (gpu?.powerWatts !== undefined) gpuTitleParts.push(`${Math.round(gpu.powerWatts)} W`);
  if (gpu?.smClockMhz !== undefined) gpuTitleParts.push(`${Math.round(gpu.smClockMhz)} MHz`);
  if (status?.vramBreakdown) {
    const b = status.vramBreakdown;
    gpuTitleParts.push(
      `Model ${formatGb(b.weightsMb)}G + conversation memory (${b.kvPrecision}) ${formatGb(b.kvCacheMb)}G + working space ${formatGb(b.computeMb)}G + display ${formatGb(b.displayOsMb)}G`,
    );
  }

  return (
    <header className="escapement">
      <button type="button" className="btn btn--quiet" onClick={onOpenHistory} title={`Your conversations (${modKey}+B)`}>
        <Mark className="escapement__mark" />
        <span className="escapement__hide-narrow">Chats</span>
      </button>
      <button type="button" className="chip" onClick={onOpenModels} aria-label={`Model: ${chipLabel}, ${chipStatus}. Change model`} title={`${chipLabel}: ${chipStatus}`}>
        <span className="dot" data-state={dotState} aria-hidden="true" />
        <span className="chip__label">{chipLabel}</span>
      </button>

      {swap ? (
        <span className="escapement__item" role="status">
          <span className="vram" role="progressbar" aria-label={`Loading ${swap.to}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(swapProgress * 100)}>
            <span style={{ transform: `scaleX(${swapProgress})` }} />
          </span>
          <span className="num escapement__hide-narrow">loading · ~{formatSeconds(swap.estMs)}</span>
        </span>
      ) : gpu ? (
        <button
          type="button"
          className="btn btn--quiet escapement__item"
          style={{ paddingInline: "var(--s-2)", minBlockSize: "26px" }}
          onClick={onOpenEngines}
          title={`Graphics card memory in use. ${gpuTitleParts.join(" · ")}`}
        >
          <span
            className="vram"
            role="meter"
            aria-label="GPU memory in use"
            aria-valuemin={0}
            aria-valuemax={gpu.totalMb}
            aria-valuenow={gpu.usedMb}
            aria-valuetext={`${formatGb(gpu.usedMb)} of ${formatGb(gpu.totalMb)} GB`}
            data-pressure={spillover || fraction > HIGH_PRESSURE ? "high" : "normal"}
          >
            <span style={{ transform: `scaleX(${fraction})` }} />
          </span>
          <span className="num escapement__hide-narrow">
            {formatGb(gpu.usedMb)} / {formatGb(gpu.totalMb)} GB
            {gpu.temperatureC !== undefined ? ` · ${Math.round(gpu.temperatureC)}°C` : ""}
          </span>
        </button>
      ) : null}

      {status && status.queueDepth > 0 ? (
        <span className="escapement__item num" role="status">
          queue {status.queueDepth}
        </span>
      ) : null}

      {status && status.pendingGates > 0 ? (
        <button type="button" className="btn btn--quiet" onClick={onOpenApprovals} style={{ color: "var(--warn)" }} title="A task is waiting for your approval" aria-label={`${status.pendingGates} approval${status.pendingGates === 1 ? "" : "s"} waiting`}>
          ⚑ <span className="num">{status.pendingGates}</span>
          <span className="escapement__hide-narrow">to approve</span>
        </button>
      ) : null}

      {activeDownloads.length > 0 ? (
        <button type="button" className="btn btn--quiet num" onClick={onOpenEngines} aria-label={`Downloading ${activeDownloads.map((d) => d.model).join(", ")}. Open models`}>
          ↓ {dlTotal > 0 ? `${Math.floor((dlDone / dlTotal) * 100)}%` : "…"}
          <span className="escapement__hide-narrow escapement__dl-name" title={activeDownloads.length === 1 ? activeDownloads[0]?.model : undefined}>
            {activeDownloads.length === 1 ? activeDownloads[0]?.model : `${activeDownloads.length} models`}
          </span>
        </button>
      ) : null}

      {warningCount > 0 ? (
        <button type="button" className="btn btn--quiet" onClick={onOpenEngines} style={{ color: "var(--warn)" }} title="Suggestions for your AI setup" aria-label={`${warningCount} setup suggestion${warningCount === 1 ? "" : "s"}. Open models`}>
          ⚠ <span className="num">{warningCount}</span>
        </button>
      ) : null}

      {!connected ? (
        <span className="escapement__item" role="status" style={{ color: "var(--danger)" }}>
          Reconnecting to the server…
        </span>
      ) : null}

      <span className="escapement__spacer" />
      <button type="button" className="btn btn--quiet" onClick={onOpenEngines} title="Download models, start your AI engine, check memory" aria-label="Models & engines">
        <span aria-hidden="true">▤</span>
        <span className="escapement__hide-narrow">Models</span>
      </button>
      <button type="button" className="btn btn--quiet" onClick={onOpenWorkspaces} title="Project folders the AI may read and (with your approval) change" aria-label="Project folders">
        <span aria-hidden="true">▢</span>
        <span className="escapement__hide-narrow">Folders</span>
      </button>
      <button type="button" className="btn btn--quiet" onClick={onOpenConnections} title="Gmail and web research: accounts and online sources the AI can use" aria-label="Connections">
        <span aria-hidden="true">🔗</span>
        <span className="escapement__hide-narrow">Connections</span>
      </button>
      <button type="button" className="btn btn--quiet" onClick={onOpenTasks} title={`Tasks you've handed to the AI (${modKey}+\\)`} aria-label={liveTaskCount > 0 ? `Tasks, ${liveTaskCount} in progress` : "Tasks"}>
        <span aria-hidden="true">✓</span>
        <span className="escapement__hide-narrow">Tasks</span>
        {liveTaskCount > 0 ? <span className="num">({liveTaskCount})</span> : null}
      </button>
      <div className="mode-switch escapement__layout-switch" role="group" aria-label={`View (${modKey}+Shift+3)`}>
        <button
          type="button"
          aria-pressed={layout === "desk"}
          onClick={() => onLayoutChange("desk")}
          title="Chat only"
        >
          Chat
        </button>
        <button
          type="button"
          aria-pressed={layout === "split"}
          onClick={() => onLayoutChange("split")}
          title="Chat + 3D office view, where you can watch the AI work"
        >
          Split
        </button>
        <button
          type="button"
          aria-pressed={layout === "atelier"}
          onClick={() => onLayoutChange("atelier")}
          title={`3D office view, full screen (${modKey}+Shift+3)`}
        >
          3D
        </button>
      </div>
      <button
        type="button"
        className="btn btn--quiet"
        onClick={onOpenIntel}
        title={`AI news and the best models for your PC, from official sources (uses the internet; ${modKey}+Shift+I)`}
        aria-label="AI News"
      >
        {/* The glyph keeps the button visible and labelled when the strip hides text at narrow widths. */}
        <span aria-hidden="true">◎</span>
        <span className="escapement__hide-narrow">AI News</span>
      </button>
      <button
        type="button"
        className="btn btn--quiet"
        onClick={onOpenLab}
        title={`Test my model: same questions with and without Clockwork (${modKey}+Shift+L)`}
        aria-label="Test my model"
      >
        <span aria-hidden="true">⇄</span>
        <span className="escapement__hide-narrow">Test model</span>
      </button>
      <button
        type="button"
        className="btn btn--quiet"
        onClick={onOpenBench}
        title={`Regulator Bench: your own test questions, certificates and tuning (${modKey}+Shift+G)`}
        aria-label="Regulator Bench"
      >
        <span aria-hidden="true">◷</span>
        <span className="escapement__hide-narrow">Bench</span>
      </button>
      <button
        type="button"
        className="btn btn--quiet"
        onClick={onOpenResearch}
        title="A cited report from your folder and, if you choose, the web. You approve each search first."
        aria-label="Research report"
      >
        <span aria-hidden="true">❧</span>
        <span className="escapement__hide-narrow">Research</span>
      </button>
      <button
        type="button"
        className="btn btn--quiet"
        onClick={onOpenEditor}
        title="Paste or open a text and get suggested edits you accept or reject one by one"
        aria-label="Edit with suggestions"
      >
        <span aria-hidden="true">¶</span>
        <span className="escapement__hide-narrow">Edit</span>
      </button>
      <button
        type="button"
        className="btn btn--quiet"
        onClick={onOpenWriting}
        title="Find which of your models writes your emails, summaries and papers best"
        aria-label="Best writer: which model writes best"
      >
        <span aria-hidden="true">✎</span>
        <span className="escapement__hide-narrow">Best writer</span>
      </button>
      <button type="button" className="btn btn--quiet" onClick={onOpenDeck} aria-keyshortcuts="Control+K" title="Search every action, model and conversation">
        <span className="escapement__hide-narrow">Commands</span>
        <kbd>{modKey}</kbd>
        <kbd>K</kbd>
      </button>
    </header>
  );
}
