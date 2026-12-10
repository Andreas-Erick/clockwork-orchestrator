import { useState } from "react";
import { estimateLoadMs, type Download, type EngineStatus, type ProviderStatus } from "@co/core";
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
      setShieldNote(err instanceof ApiError ? err.message : "Couldn't apply co-tenancy tuning.");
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
            <h2 id="engines-title">Engines &amp; Workstation Physics</h2>
            <div style={{ display: "flex", gap: "var(--s-2)" }}>
              <button type="button" className="btn" onClick={onRescan} disabled={scanning} aria-busy={scanning}>
                {scanning ? "Scanning…" : "Rescan"}
              </button>
              <button type="button" className="btn btn--quiet" onClick={onClose} aria-label="Close engines">
                Close
              </button>
            </div>
          </div>

          {gpu ? (
            <section className="hw-card" aria-label="GPU Hardware Telemetry">
              <div className="hw-card__row num">
                <strong>{gpu.name}</strong>
                <span>
                  {formatGb(gpu.usedMb)} / {formatGb(gpu.totalMb)} GB VRAM
                  {gpu.temperatureC !== undefined ? ` · ${Math.round(gpu.temperatureC)} °C` : ""}
                  {gpu.powerWatts !== undefined
                    ? ` · ${Math.round(gpu.powerWatts)}${gpu.powerLimitWatts ? `/${Math.round(gpu.powerLimitWatts)}` : ""} W`
                    : ""}
                  {gpu.smClockMhz !== undefined ? ` · ${Math.round(gpu.smClockMhz)} MHz` : ""}
                </span>
              </div>

              {breakdown ? (
                <div className="vram-breakdown num">
                  <div className="vram-seg" aria-label="Four-part GPU memory budget">
                    <span style={{ flex: breakdown.weightsMb, background: "var(--accent)" }} title={`Weights: ${formatGb(breakdown.weightsMb)} GB`} />
                    <span style={{ flex: breakdown.kvCacheMb, background: "var(--ok)" }} title={`KV Cache (${breakdown.kvPrecision}): ${formatGb(breakdown.kvCacheMb)} GB`} />
                    <span style={{ flex: breakdown.computeMb, background: "var(--warn)" }} title={`Compute buffers: ${formatGb(breakdown.computeMb)} GB`} />
                    <span style={{ flex: breakdown.displayOsMb, background: "var(--ink-2)" }} title={`Display & OS: ${formatGb(breakdown.displayOsMb)} GB`} />
                    <span style={{ flex: Math.max(1, breakdown.freeMb), background: "transparent" }} />
                  </div>
                  <div className="vram-legend">
                    <span>● Weights {formatGb(breakdown.weightsMb)}G</span>
                    <span>● KV ({breakdown.kvPrecision}) {formatGb(breakdown.kvCacheMb)}G</span>
                    <span>● Compute {formatGb(breakdown.computeMb)}G</span>
                    <span>● Display/OS {formatGb(breakdown.displayOsMb)}G</span>
                    <span>Free ~{formatGb(breakdown.freeMb)}G</span>
                  </div>
                </div>
              ) : null}

              <div className="hw-card__actions">
                <button type="button" className="btn" disabled={shieldBusy} onClick={() => void applyShield()}>
                  {shieldBusy
                    ? "Tuning…"
                    : status?.coTenancy?.runnerPriorityOptimized
                      ? "Smooth Desktop Shield active ✓"
                      : "Enable Smooth Desktop Shield"}
                </button>
                <span style={{ fontSize: "var(--fs-meta)", color: "var(--ink-2)" }}>
                  Demotes background runner priority to BelowNormal &amp; reserves OS CPU cores so browsers and IDEs never stutter.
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
            <div className="empty" style={{ paddingBlock: "var(--s-4)" }}>
              {startable.length > 0 ? (
                <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                  {startable.map((e, i) => (
                    <button key={e.id} type="button" className={i === 0 ? "btn btn--primary" : "btn"} disabled={starting !== null} onClick={() => onStart(e.id)}>
                      {starting === e.id ? `Starting ${e.label}…` : `Start ${e.label} (with q8_0 KV & Flash Attention)`}
                    </button>
                  ))}
                </div>
              ) : null}
              <p>
                No engine is running. Start one of these, then press Rescan: <strong>Ollama</strong> (port 11434), <strong>LM Studio</strong>&apos;s local server (port 1234),{" "}
                <strong>llama.cpp</strong>&apos;s llama-server (port 8080), or a <strong>vLLM</strong> server (port 8000).
              </p>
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
                  <p>
                    ⚠ {w.message}
                    {w.fix ? (
                      <>
                        <br />
                        Fix: <code>{w.fix}</code>
                      </>
                    ) : null}
                  </p>
                  {w.fix ? <CopyButton text={w.fix.split("   ")[0] ?? w.fix} /> : null}
                </div>
              ))}
              {e.models.length > 0 ? (
                <div className="table-wrap">
                  <table className="models">
                    <thead>
                      <tr>
                        <th scope="col">Model &amp; Precision</th>
                        <th scope="col" className="num">
                          Size
                        </th>
                        <th scope="col">RULER / Status</th>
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
                                {m.quantization ? <span className="pill" style={{ marginInlineStart: "var(--s-2)" }}>{m.quantization}</span> : null}
                                {m.bitsPerWeight ? <span className="num" style={{ color: "var(--ink-2)", fontSize: "var(--fs-meta)", marginInlineStart: "var(--s-1)" }}>({m.bitsPerWeight} bpw)</span> : null}
                                {m.isEmbeddingOnly ? <span className="pill pill--accent" style={{ marginInlineStart: "var(--s-2)" }}>RAG Embedder</span> : null}
                              </div>
                              {m.qualityWarnings?.map((qw) => (
                                <div key={qw} className="downloads__warning" style={{ marginBlockStart: "2px" }}>
                                  ⚠ {qw}
                                </div>
                              ))}
                            </td>
                            <td className="num">{formatBytes(m.sizeBytes)}</td>
                            <td style={{ color: "var(--ink-2)", fontVariantNumeric: "tabular-nums" }}>
                              {m.rulerEffectiveCtx ? `${Math.round(m.rulerEffectiveCtx / 1024)}K RULER · ` : ""}
                              {resident ? "Loaded" : e.id === "ollama" ? `~${formatSeconds(estimateLoadMs(m.sizeBytes))} load` : "Engine-managed"}
                            </td>
                            <td style={{ textAlign: "end" }}>
                              {m.isEmbeddingOnly ? (
                                <span style={{ fontSize: "var(--fs-meta)", color: "var(--ok)" }}>Auto-used by RAG</span>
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
                  {e.canPull ? "This engine has no models yet. Install a recommended checkpoint below." : "This engine has no models yet. Download one with the engine's own tools, then rescan."}
                </p>
              )}
              {e.canPull ? <DownloadPanel provider={e.id} downloads={downloads} /> : null}
            </section>
          ))}

          {offline.length > 0 ? (
            <section className="engine" aria-label="Not running">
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
