import { useState } from "react";
import { OLLAMA_DOWNLOAD_URL } from "../lib/onboarding.ts";
import {
  LLAMACPP_PRESETS,
  buildLlamaServerArgs,
  estimateLoadMs,
  formatLlamaServerCommand,
  type Download,
  type EngineStatus,
  type LlamaCppPresetId,
  type ProviderStatus,
} from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { formatBytes, formatGb, formatSeconds } from "../lib/format.ts";
import { useModalDialog } from "../lib/hooks.ts";
import { DownloadPanel } from "./DownloadPanel.tsx";

interface Props {
  readonly open: boolean;
  readonly engines: readonly ProviderStatus[] | null;
  readonly scanning: boolean;
  readonly scanError: string | null;
  readonly status: EngineStatus | null;
  readonly selected: { provider: string; model: string } | null;
  readonly downloads: readonly Download[];
  readonly starting: ProviderStatus["id"] | null;
  readonly onStart: (id: ProviderStatus["id"]) => void;
  readonly onClose: () => void;
  readonly onRescan: () => void;
  readonly onSelect: (provider: ProviderStatus["id"], model: string) => void;
}

function llamaPort(engines: readonly ProviderStatus[]): number {
  const url = engines.find((e) => e.id === "llamacpp")?.baseUrl;
  return Number((url ? URL.parse(url)?.port : undefined) || 8080);
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      {copied ? "Copied ✓" : "Copy command"}
    </button>
  );
}

/** Named llama-server launch presets, shown as a copyable command (flags documented in the llama.cpp server README). */
function LlamaCppPresets({ port }: { port: number }) {
  const [preset, setPreset] = useState<LlamaCppPresetId>("standard");
  const chosen = LLAMACPP_PRESETS.find((p) => p.id === preset) ?? LLAMACPP_PRESETS[0]!;
  const command = formatLlamaServerCommand("llama-server", buildLlamaServerArgs({ preset, model: "<path to model.gguf>", port }));
  return (
    <details className="engine">
      <summary>Run llama.cpp yourself? Pick how to start it</summary>
      <div style={{ display: "grid", gap: "var(--s-2)", marginBlockStart: "var(--s-2)" }}>
        <label style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
          <span>Start-up preset</span>
          <select value={preset} onChange={(e) => setPreset(e.target.value as LlamaCppPresetId)}>
            {LLAMACPP_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
        <p style={{ margin: 0, fontSize: "var(--fs-small)", color: "var(--ink-2)" }}>{chosen.description}</p>
        <code style={{ overflowWrap: "anywhere" }}>{command}</code>
        <div>
          <CopyButton text={command} />
        </div>
        <p style={{ margin: 0, fontSize: "var(--fs-meta)", color: "var(--ink-2)" }}>
          Run this in a terminal, then press Check again. To start it from here instead, set CO_LLAMACPP_EXE (path to llama-server), CO_LLAMACPP_MODEL
          (path to the model) and CO_LLAMACPP_PRESET={preset} before starting Clockwork.
        </p>
      </div>
    </details>
  );
}

export function EnginesSheet({ open, engines, scanning, scanError, status, selected, downloads, starting, onStart, onClose, onRescan, onSelect }: Props) {
  const startable = (engines ?? []).filter((e) => !e.reachable && e.canStart);
  const ref = useModalDialog(open, onClose);
  const reachable = engines?.filter((e) => e.reachable) ?? [];
  const offline = engines?.filter((e) => !e.reachable) ?? [];
  const isResident = (p: string, m: string) => status?.resident.some((r) => r.provider === p && r.model === m) ?? false;
  const [shieldBusy, setShieldBusy] = useState(false);
  const [shieldNote, setShieldNote] = useState<string | null>(null);

  const applyShield = async () => {
    if (shieldBusy) return;
    setShieldBusy(true);
    try {
      const res = await api.applyCoTenancyShield();
      setShieldNote(res.message);
    } catch (err) {
      setShieldNote(err instanceof ApiError ? err.message : "Couldn't lower the AI's priority. Start a chat, then try again.");
    } finally {
      setShieldBusy(false);
    }
  };

  const gpu = status?.gpu ?? null;
  const breakdown = status?.vramBreakdown ?? null;

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="engines-title" style={{ inlineSize: "min(820px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="engines-title">Models &amp; engines</h2>
              <p style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-meta)", color: "var(--ink-2)" }}>
                The engine is the free helper app that runs AI models on your PC; models are the AI &quot;brains&quot; you download into it.
              </p>
            </div>
            <div style={{ display: "flex", gap: "var(--s-2)" }}>
              <button type="button" className="btn" onClick={onRescan} disabled={scanning} aria-busy={scanning}>
                {scanning ? "Checking…" : "Check again"}
              </button>
              <button type="button" className="btn btn--quiet" onClick={onClose} aria-label="Close models and engines">
                Close
              </button>
            </div>
          </div>

          {gpu ? (
            <section className="hw-card" aria-label="Your graphics card">
              <div className="hw-card__row num">
                <strong>{gpu.name}</strong>
                <span>
                  {formatGb(gpu.usedMb)} / {formatGb(gpu.totalMb)} GB graphics memory
                  {gpu.temperatureC !== undefined ? ` · ${Math.round(gpu.temperatureC)} °C` : ""}
                  {gpu.powerWatts !== undefined
                    ? ` · ${Math.round(gpu.powerWatts)}${gpu.powerLimitWatts ? `/${Math.round(gpu.powerLimitWatts)}` : ""} W`
                    : ""}
                  {gpu.smClockMhz !== undefined ? ` · ${Math.round(gpu.smClockMhz)} MHz` : ""}
                </span>
              </div>

              {breakdown ? (
                <div className="vram-breakdown num">
                  <div className="vram-seg" aria-label="What is using your graphics memory">
                    <span style={{ flex: breakdown.weightsMb, background: "var(--accent)" }} title={`The model itself (weights): ${formatGb(breakdown.weightsMb)} GB`} />
                    <span style={{ flex: breakdown.kvCacheMb, background: "var(--ok)" }} title={`Conversation memory (KV cache, ${breakdown.kvPrecision}): ${formatGb(breakdown.kvCacheMb)} GB`} />
                    <span style={{ flex: breakdown.computeMb, background: "var(--warn)" }} title={`Working space (compute buffers): ${formatGb(breakdown.computeMb)} GB`} />
                    <span style={{ flex: breakdown.displayOsMb, background: "var(--ink-2)" }} title={`Display & OS: ${formatGb(breakdown.displayOsMb)} GB`} />
                    <span style={{ flex: Math.max(1, breakdown.freeMb), background: "transparent" }} />
                  </div>
                  <div className="vram-legend">
                    <span>● Model {formatGb(breakdown.weightsMb)}G</span>
                    <span title={`KV cache, ${breakdown.kvPrecision}`}>● Conversation memory {formatGb(breakdown.kvCacheMb)}G</span>
                    <span>● Working space {formatGb(breakdown.computeMb)}G</span>
                    <span>● Screen &amp; Windows {formatGb(breakdown.displayOsMb)}G</span>
                    <span>Free ~{formatGb(breakdown.freeMb)}G</span>
                  </div>
                </div>
              ) : null}

              <div className="hw-card__actions">
                <button type="button" className="btn" disabled={shieldBusy} onClick={() => void applyShield()}>
                  {shieldBusy
                    ? "Tuning…"
                    : status?.coTenancy?.runnerPriorityOptimized
                      ? "Keeping your PC smooth ✓"
                      : "Keep my PC smooth"}
                </button>
                <span style={{ fontSize: "var(--fs-meta)", color: "var(--ink-2)" }} title="Sets the engine to BelowNormal priority and keeps CPU cores free for Windows">
                  Runs the AI at lower priority, so your browser and other apps stay responsive while it works.
                </span>
              </div>
              {shieldNote ? (
                <p style={{ margin: 0, fontSize: "var(--fs-meta)", color: "var(--ok)" }} role="status">
                  {shieldNote}
                </p>
              ) : null}
            </section>
          ) : null}

          {scanError ? (
            <div className="turn__error" role="alert">
              <p>{scanError}</p>
              <button type="button" className="btn" onClick={onRescan}>
                Retry
              </button>
            </div>
          ) : null}

          {engines !== null && reachable.length === 0 && !scanError ? (
            <div className="empty" style={{ paddingBlock: "var(--s-4)", display: "grid", gap: "var(--s-3)", justifyItems: "start", textAlign: "start" }}>
              <p style={{ margin: 0 }}>
                {startable.length > 0
                  ? "Your AI engine is installed but not running. Start it with one click:"
                  : "Clockwork needs a free helper app called Ollama to run AI on your PC. Install it, open it once, and come back: it's detected automatically."}
              </p>
              <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                {startable.length > 0 ? (
                  startable.map((e, i) => (
                    <button
                      key={e.id}
                      type="button"
                      className={i === 0 ? "btn btn--primary" : "btn"}
                      disabled={starting !== null}
                      onClick={() => onStart(e.id)}
                      title={e.id === "ollama" ? "Starts Ollama with memory-saving settings (q8_0 KV cache, Flash Attention)" : undefined}
                    >
                      {starting === e.id ? `Starting ${e.label}…` : `Start ${e.label}`}
                    </button>
                  ))
                ) : (
                  <a className="btn btn--primary" href={OLLAMA_DOWNLOAD_URL} target="_blank" rel="noreferrer noopener">
                    Download Ollama (free)
                  </a>
                )}
              </div>
              <details>
                <summary>Already use LM Studio, llama.cpp or vLLM?</summary>
                <p style={{ margin: "var(--s-2) 0 0" }}>
                  Start its local server and press Check again. Clockwork looks for <strong>Ollama</strong> on port 11434, <strong>LM Studio</strong> on 1234,{" "}
                  <strong>llama.cpp</strong>&apos;s llama-server on 8080 and <strong>vLLM</strong> on 8000.
                </p>
              </details>
            </div>
          ) : null}

          {reachable.map((e) => (
            <section key={e.id} className="engine" aria-label={e.label}>
              <div className="engine__row">
                <span className="dot" data-state="resident" aria-hidden="true" />
                <span className="engine__name">
                  {e.label}
                  {e.version ? ` ${e.version}` : ""}
                </span>
                <span className="engine__addr">{e.baseUrl}</span>
                <span className="engine__state num">
                  {e.models.length} model{e.models.length === 1 ? "" : "s"}
                </span>
              </div>
              {e.warnings.map((w) => (
                <div key={w.code} className="notice" role="note">
                  <p>⚠ {w.message}</p>
                  {w.fix ? (
                    <details style={{ flexBasis: "100%" }}>
                      <summary>Advanced: the command that fixes it</summary>
                      <p>
                        <code>{w.fix}</code> <CopyButton text={w.fix.split("   ")[0] ?? w.fix} />
                      </p>
                    </details>
                  ) : null}
                </div>
              ))}
              {e.models.length > 0 ? (
                <div className="table-wrap">
                  <table className="models">
                    <thead>
                      <tr>
                        <th scope="col">Model</th>
                        <th scope="col" className="num">
                          Size
                        </th>
                        <th scope="col">Memory &amp; status</th>
                        <th scope="col">
                          <span className="sr-only">Use</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {e.models.map((m) => {
                        const resident = isResident(e.id, m.id);
                        const chosen = selected?.provider === e.id && selected.model === m.id;
                        return (
                          <tr key={m.id}>
                            <td style={{ overflowWrap: "anywhere" }}>
                              <div>
                                <strong>{m.id}</strong>
                                {m.parameterSize ? <span style={{ color: "var(--ink-2)" }}> · {m.parameterSize}</span> : null}
                                {m.quantization ? <span className="pill" style={{ marginInlineStart: "var(--s-2)" }} title="Compression level (quantization)">{m.quantization}</span> : null}
                                {m.bitsPerWeight ? <span className="num" style={{ color: "var(--ink-2)", fontSize: "var(--fs-meta)", marginInlineStart: "var(--s-1)" }}>({m.bitsPerWeight} bpw)</span> : null}
                                {m.isEmbeddingOnly ? <span className="pill pill--accent" style={{ marginInlineStart: "var(--s-2)" }} title="Embedding model used by RAG">Helper for file search</span> : null}
                                {m.remote ? <span className="pill pill--warn" style={{ marginInlineStart: "var(--s-2)" }} title="What you send to this model leaves your PC. It is never chosen automatically and can't be used with files, folders, email or tasks.">Runs on Ollama's servers</span> : null}
                              </div>
                              {m.qualityWarnings?.map((qw) => (
                                <div key={qw} className="downloads__warning" style={{ marginBlockStart: "2px" }}>
                                  ⚠ {qw}
                                </div>
                              ))}
                            </td>
                            <td className="num">{m.remote ? "–" : formatBytes(m.sizeBytes)}</td>
                            <td style={{ color: "var(--ink-2)", fontVariantNumeric: "tabular-nums" }}>
                              {m.rulerEffectiveCtx ? <span title={`Reliable context (RULER): ${m.rulerEffectiveCtx} tokens`}>remembers ~{Math.round((m.rulerEffectiveCtx * 0.75) / 1000)}K words · </span> : null}
                              {m.remote ? "Not on this PC" : resident ? "Ready" : e.id === "ollama" ? `~${formatSeconds(estimateLoadMs(m.sizeBytes))} to load` : "Managed by the engine"}
                            </td>
                            <td style={{ textAlign: "end" }}>
                              {m.isEmbeddingOnly ? (
                                <span style={{ fontSize: "var(--fs-meta)", color: "var(--ok)" }}>Used automatically</span>
                              ) : chosen ? (
                                <span style={{ fontSize: "var(--fs-meta)", color: "var(--accent)" }}>In use</span>
                              ) : (
                                <button type="button" className="btn" onClick={() => onSelect(e.id, m.id)}>
                                  Use
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" }}>
                  {e.canPull ? "No models yet. Pick one below: the recommended one fits your PC." : "No models yet. Download one with this engine's own app, then press Check again."}
                </p>
              )}
              {e.canPull ? <DownloadPanel provider={e.id} downloads={downloads} gpuKnown={gpu !== null} openList={e.models.every((m) => m.isEmbeddingOnly)} /> : null}
            </section>
          ))}

          {engines !== null ? <LlamaCppPresets port={llamaPort(engines)} /> : null}

          {offline.length > 0 ? (
            <section className="engine" aria-label="Other engines (not running)">
              {offline.map((e) => (
                <div key={e.id} className="engine__row" style={{ color: "var(--ink-2)" }}>
                  <span className="dot" data-state="idle" aria-hidden="true" />
                  <span>{e.label}</span>
                  <span className="engine__addr">{e.baseUrl}</span>
                  <span className="engine__state">{starting === e.id ? "starting…" : "not running"}</span>
                  {e.canStart ? (
                    <button type="button" className="btn" disabled={starting !== null} onClick={() => onStart(e.id)} aria-label={`Start ${e.label}`}>
                      {starting === e.id ? "Starting…" : "Start"}
                    </button>
                  ) : null}
                </div>
              ))}
            </section>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}
