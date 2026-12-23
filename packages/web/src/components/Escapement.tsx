import type { Download, EngineStatus } from "@co/core";
import { formatGb, formatSeconds, modKey } from "../lib/format.ts";
import { useNow } from "../lib/hooks.ts";
import type { LayoutMode } from "../state/prefs.ts";
import { HeaderMenu } from "./HeaderMenu.tsx";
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
  readonly onOpenReview: () => void;
  readonly onOpenLab: () => void;
  readonly onOpenIntel: () => void;
  readonly onOpenBench: () => void;
  readonly onOpenWriting: () => void;
  readonly onOpenResearch: () => void;
  readonly onOpenEditor: () => void;
  readonly onOpenQuiz: () => void;
  readonly onOpenSkills: () => void;
  readonly onOpenWorkspaces: () => void;
  readonly onOpenConnections: () => void;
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
  onOpenReview,
  onOpenLab,
  onOpenIntel,
  onOpenBench,
  onOpenWriting,
  onOpenResearch,
  onOpenEditor,
  onOpenQuiz,
  onOpenSkills,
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
  const spillover = status?.coTenancy?.spilloverDetected ?? false;
  const fraction = gpu ? Math.min(1, gpu.usedMb / gpu.totalMb) : 0;
  /** Memory only needs a place in the bar when it is running out; the rest is under AI models. */
  const memoryTight = spillover || fraction > HIGH_PRESSURE;
  const swapProgress = swap ? Math.min(0.95, (now - Date.parse(swap.startedAt)) / Math.max(1, swap.estMs)) : 0;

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
            ? "loaded on your graphics card"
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

  const groups = [
    {
      label: "Make something",
      items: [
        { label: "Research report", hint: "A report with sources, from your folder and, if you choose, the web", run: onOpenResearch },
        { label: "Edit text", hint: "Suggested edits you accept or reject one by one", run: onOpenEditor },
        { label: "Quiz me", hint: "Questions from a document, repeated until you remember it", run: onOpenQuiz },
      ],
    },
    {
      label: "Set up",
      items: [
        { label: "Folders", hint: "Files the AI may read and, with your approval, change", run: onOpenWorkspaces },
        { label: "Connections", hint: "Gmail accounts and web research", run: onOpenConnections },
        { label: "Skills", hint: "Instructions for how you want work done, switched on per chat", run: onOpenSkills },
        {
          label: "AI models",
          hint: warningCount > 0 ? `Download, start, check memory. ${warningCount} suggestion${warningCount === 1 ? "" : "s"} for your setup` : "Download models, start your AI engine, check memory",
          run: onOpenEngines,
        },
      ],
    },
    {
      label: "Look around",
      items: [
        { label: "Find anything", hint: `Any action, model or chat by name (${modKey}+K)`, run: onOpenDeck },
        { label: "3D office", hint: `Watch the AI work, next to your chat (${modKey}+Shift+3)`, run: () => onLayoutChange("split") },
      ],
    },
    {
      label: "Compare and test models",
      folded: true,
      items: [
        { label: "Which model writes best?", hint: "Compares your models on emails, summaries and papers", run: onOpenWriting },
        { label: "Test my model", hint: `The same questions with and without Clockwork (${modKey}+Shift+L)`, run: onOpenLab },
        { label: "My test questions", hint: `Check any model against your own questions (${modKey}+Shift+G)`, run: onOpenBench },
        { label: "AI news", hint: `New models from official sources, uses the internet (${modKey}+Shift+I)`, run: onOpenIntel },
      ],
    },
  ];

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
      ) : gpu && memoryTight ? (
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
            data-pressure="high"
          >
            <span style={{ transform: `scaleX(${fraction})` }} />
          </span>
          <span className="num escapement__hide-mid">
            {formatGb(gpu.usedMb)} / {formatGb(gpu.totalMb)} GB
            {gpu.temperatureC !== undefined ? ` · ${Math.round(gpu.temperatureC)}°C` : ""}
          </span>
        </button>
      ) : null}

      {status && status.queueDepth > 0 ? (
        <span className="escapement__item num" role="status">
          {status.queueDepth} waiting
        </span>
      ) : null}

      {status && status.pendingGates > 0 ? (
        <button type="button" className="btn btn--quiet" onClick={onOpenApprovals} style={{ color: "var(--warn)" }} title="A task is waiting for your OK" aria-label={`${status.pendingGates} task approval${status.pendingGates === 1 ? "" : "s"} waiting. Open`}>
          ⚑ <span className="num">{status.pendingGates}</span>
          <span className="escapement__hide-narrow">to approve</span>
        </button>
      ) : null}

      {status?.toReview ? (
        <button type="button" className="btn btn--quiet" onClick={onOpenReview} title="Your scheduled tasks prepared email changes. Nothing changes until you decide" aria-label={`${status.toReview} email change${status.toReview === 1 ? "" : "s"} to review. Open`}>
          ✉ <span className="num">{status.toReview}</span>
          <span className="escapement__hide-narrow">to review</span>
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

      {!connected ? (
        <span className="escapement__item" role="status" style={{ color: "var(--danger)" }}>
          Reconnecting to the server…
        </span>
      ) : null}

      <span className="escapement__spacer" />
      {layout !== "desk" ? (
        <div className="mode-switch escapement__layout-switch" role="group" aria-label={`View (${modKey}+Shift+3)`}>
          <button type="button" aria-pressed={false} onClick={() => onLayoutChange("desk")} title="Close the 3D office">
            Chat only
          </button>
          <button type="button" aria-pressed={layout === "split"} onClick={() => onLayoutChange("split")} title="Chat and the 3D office side by side, where you can watch the AI work">
            Both
          </button>
          <button type="button" aria-pressed={layout === "atelier"} onClick={() => onLayoutChange("atelier")} title={`3D office, full screen (${modKey}+Shift+3)`}>
            3D
          </button>
        </div>
      ) : null}
      <nav className="escapement__nav" aria-label="Main">
        <button type="button" className="btn btn--quiet" onClick={onOpenTasks} title="Tasks you've handed to the AI, and tasks on a schedule">
          {liveTaskCount > 0 ? `Tasks (${liveTaskCount})` : "Tasks"}
        </button>
        <HeaderMenu label="Menu" title="Reports, editing, folders, connections and models" groups={groups} />
      </nav>
    </header>
  );
}
