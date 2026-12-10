import type { Conversation, EngineStatus, ModelInfo, TaskState, TaskSummary } from "@co/core";
import { estimateLoadMs } from "@co/core";
import { formatBytes, formatGb, formatRelative, formatSeconds, modKey } from "../lib/format.ts";
import { Mark } from "./Mark.tsx";

const RUN_ICON: Record<TaskState, string> = {
  draft: "○",
  planning: "●",
  awaiting_plan_approval: "◇",
  running: "●",
  awaiting_tool_approval: "⚑",
  verifying: "●",
  done: "✓",
  failed: "✕",
  cancelled: "–",
};

const STARTERS: readonly { mode: "chat" | "delegate"; label: string; text: string }[] = [
  {
    mode: "chat",
    label: "Chat · PAL Verified Math",
    text: "Reconcile 17 drives @ 189.40 EUR (7.5% discount) + 23 DIMMs @ 247.85 EUR (12.25% discount) + 19% VAT to the exact cent.",
  },
  {
    mode: "chat",
    label: "Chat · Adaptive Reasoning",
    text: "Explain why 8-bit KV cache quantization (q8_0) halves context VRAM without triggering discriminative alignment collapse.",
  },
  {
    mode: "delegate",
    label: "Delegate · Surgical Tools",
    text: "Search this workspace for TODO comments and compile a grouped summary in todos.md.",
  },
];

interface Props {
  readonly selection: { provider: string; model: string; info: ModelInfo } | null;
  readonly status: EngineStatus | null;
  readonly conversations: readonly Conversation[];
  /** True until the first engine scan / conversation list arrives: show "checking", not a false "none". */
  readonly enginesLoading?: boolean;
  readonly conversationsLoading?: boolean;
  readonly runs: readonly TaskSummary[];
  readonly blockedReason: string | null;
  readonly onStarter: (mode: "chat" | "delegate", text: string) => void;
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

  return (
    <div className="home">
      <header className="home__hero">
        <Mark className="home__mark" />
        <div>
          <h1>Compound local intelligence, 100% on your machine.</h1>
          <p>
            {p.selection
              ? `Steered ${p.selection.model} with adaptive thinking budgets, air-gapped PAL compute, 5-stage SQLite Hybrid RAG, and surgical approval-gated delegation.`
              : "Start a local engine and pick a hardware-fitted checkpoint to begin. Nothing ever leaves this computer."}
          </p>
        </div>
      </header>

      {p.blockedReason ? null : (
        <section className="home__starters" aria-label="Try one of these">
          {STARTERS.map((s) => (
            <button key={s.text} type="button" className="starter" onClick={() => p.onStarter(s.mode, s.text)}>
              <span className="starter__mode">{s.label}</span>
              <span className="starter__text">{s.text}</span>
            </button>
          ))}
        </section>
      )}

      <div className="home__grid">
        <section className="panel-card" aria-labelledby="home-engine">
          <h2 id="home-engine" className="panel-card__title">
            Engine &amp; Compound Lab
          </h2>
          {p.selection ? (
            <>
              <div className="panel-card__big">{p.selection.model}</div>
              <p className="panel-card__meta num">
                {resident
                  ? "Loaded in GPU memory, ready"
                  : p.selection.provider === "ollama"
                    ? `${formatBytes(p.selection.info.sizeBytes)} · loads in ~${formatSeconds(estimateLoadMs(p.selection.info.sizeBytes))} on first message`
                    : `Served by ${p.selection.provider}`}
                {p.selection.info.rulerEffectiveCtx ? ` · ${Math.round(p.selection.info.rulerEffectiveCtx / 1024)}K RULER safe ctx` : ""}
              </p>
            </>
          ) : (
            <p className="panel-card__meta" aria-busy={p.enginesLoading ? true : undefined}>
              {p.enginesLoading ? "Checking engines…" : "No model available yet."}
            </p>
          )}
          {gpu ? (
            <div className="panel-card__gpu">
              <span className="vram" role="meter" aria-label="GPU memory in use" aria-valuemin={0} aria-valuemax={gpu.totalMb} aria-valuenow={gpu.usedMb}>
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
                <button type="button" className="btn btn--primary" onClick={p.onOpenLab}>
                  Run A/B Lab
                </button>
                <button type="button" className="btn" onClick={p.onOpenAtelier}>
                  3D Atelier Floor
                </button>
                <button type="button" className="btn" onClick={p.onChooseModel}>
                  Change model
                </button>
              </>
            ) : (
              <>
                <button type="button" className="btn btn--primary" onClick={p.onOpenEngines}>
                  Open engines
                </button>
                <button type="button" className="btn" onClick={p.onOpenAtelier}>
                  3D Atelier Floor
                </button>
              </>
            )}
            <button type="button" className="btn" onClick={p.onOpenIntel}>
              AI News &amp; Best Models
            </button>
            <button type="button" className="btn btn--quiet" onClick={p.onDownload}>
              Model catalog
            </button>
          </div>
        </section>

        <section className="panel-card" aria-labelledby="home-recent">
          <h2 id="home-recent" className="panel-card__title">
            Recent conversations
          </h2>
          {p.conversations.length === 0 ? (
            <p className="panel-card__meta">
              {p.conversationsLoading ? "Loading conversations…" : "Your conversations and Glass-Box Intelligence Receipts will show up here."}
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
              All conversations <kbd>{modKey}</kbd>
              <kbd>B</kbd>
            </button>
          ) : null}
        </section>

        <section className="panel-card" aria-labelledby="home-runs">
          <h2 id="home-runs" className="panel-card__title">
            Recent runs
          </h2>
          {p.runs.length === 0 ? (
            <p className="panel-card__meta">
              No delegated tasks yet. Switch to <strong>Delegate</strong> for Repo-Scout planning, surgical <code>fs_edit</code> diffs, inline Gate editing, and 1-click file rollback.
            </p>
          ) : (
            <ul className="panel-card__list">
              {p.runs.slice(0, 5).map((r) => (
                <li key={r.id}>
                  <button type="button" className="panel-card__row" onClick={() => p.onOpenRun(r.id)}>
                    <span className="panel-card__row-icon" data-state={r.state} aria-hidden="true">
                      {RUN_ICON[r.state]}
                    </span>
                    <span className="panel-card__row-title">{r.goal}</span>
                    <span className="panel-card__row-meta">{r.state.replaceAll("_", " ")}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <p className="home__keys">
        <span>
          <kbd>{modKey}</kbd> <kbd>K</kbd> commands
        </span>
        <span>
          <kbd>{modKey}</kbd> <kbd>B</kbd> conversations
        </span>
        <span>
          <kbd>{modKey}</kbd> <kbd>Shift</kbd> <kbd>D</kbd> delegate
        </span>
        <span>
          <kbd>{modKey}</kbd> <kbd>Shift</kbd> <kbd>L</kbd> A/B intelligence lab
        </span>
        <span>
          <kbd>{modKey}</kbd> <kbd>Shift</kbd> <kbd>3</kbd> 3D atelier floor
        </span>
        <span>
          <kbd>{modKey}</kbd> <kbd>Shift</kbd> <kbd>I</kbd> AI news &amp; best-model radar
        </span>
        <span>
          <kbd>Esc</kbd> stop a reply
        </span>
      </p>
    </div>
  );
}
