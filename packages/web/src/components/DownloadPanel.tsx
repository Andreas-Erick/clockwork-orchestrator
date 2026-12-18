import { useEffect, useState, type FormEvent } from "react";
import { ModelName, type Download, type ProviderId } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { formatBytes } from "../lib/format.ts";
import { recommendModel, sortCatalog, type CatalogRec } from "../lib/onboarding.ts";

const LIBRARY_URL = "https://ollama.com/library";

export function formatEta(d: Download): string | null {
  if (!d.bytesPerSec || !d.totalBytes || d.bytesPerSec < 1) return null;
  const sec = (d.totalBytes - d.completedBytes) / d.bytesPerSec;
  if (sec < 60) return "under a minute left";
  if (sec < 3600) return `about ${Math.round(sec / 60)} min left`;
  return `about ${(sec / 3600).toFixed(1)} h left`;
}

export function downloadLine(d: Download): string {
  switch (d.status) {
    case "starting":
      return "Starting…";
    case "verifying":
      return "Verifying the download…";
    case "done":
      return `Downloaded${d.totalBytes ? ` · ${formatBytes(d.totalBytes)}` : ""}`;
    case "cancelled":
      return "Cancelled · download it again to resume where it stopped";
    case "failed":
      return d.error ?? "The download failed.";
    case "downloading": {
      const parts = [d.totalBytes ? `${formatBytes(d.completedBytes)} of ${formatBytes(d.totalBytes)}` : formatBytes(d.completedBytes)];
      if (d.bytesPerSec) parts.push(`${formatBytes(d.bytesPerSec)}/s`);
      const eta = formatEta(d);
      if (eta) parts.push(eta);
      return parts.join(" · ");
    }
  }
}

interface Props {
  readonly provider: ProviderId;
  readonly downloads: readonly Download[];
  /** A graphics card was detected, so "fits your PC" is meaningful. */
  readonly gpuKnown: boolean;
  /** Show the model list expanded (the engine has no chat models yet). */
  readonly openList: boolean;
}

export function DownloadPanel({ provider, downloads, gpuKnown, openList }: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Where the last download was started from, so its error shows next to that control. */
  const [errorFrom, setErrorFrom] = useState<"catalog" | "form">("form");
  const [pending, setPending] = useState(false);
  const [catalog, setCatalog] = useState<CatalogRec[]>([]);
  const mine = downloads.filter((d) => d.provider === provider);

  useEffect(() => {
    void api
      .catalog()
      .then((res) => setCatalog(res.items))
      .catch(() => undefined);
  }, [downloads.length]);

  const triggerDownload = async (modelTag: string, from: "catalog" | "form") => {
    if (pending) return;
    setErrorFrom(from);
    const parsed = ModelName.safeParse(modelTag);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Check the model name.");
      return;
    }
    setPending(true);
    try {
      await api.startDownload(provider, parsed.data);
      setName("");
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't start the download.");
    } finally {
      setPending(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void triggerDownload(name, "form");
  };

  const recommended = recommendModel(catalog, gpuKnown);
  const sorted = sortCatalog(catalog, recommended?.entry.id ?? null);
  return (
    <div className="downloads">
      {catalog.length > 0 ? (
        <details className="receipt" id="model-catalog" open={openList || undefined}>
          <summary>
            <span>
              Pick an AI model to download
              {gpuKnown ? ` (${catalog.filter((c) => c.fitsGpu).length} fit your graphics card)` : ""}
            </span>
          </summary>
          <div className="catalog-grid">
            {sorted.map(({ entry, fitsGpu, installed, fitLabel }) => (
              <div key={entry.id} className="catalog-card" data-fits={fitsGpu}>
                <div className="catalog-card__head">
                  <strong>{entry.title}</strong>
                  {entry.id === recommended?.entry.id ? <span className="pill pill--accent">Recommended for your PC</span> : null}
                  <span className={`pill ${fitsGpu ? "pill--ok" : "pill--warn"}`}>{entry.roleLabel}</span>
                </div>
                <p className="catalog-card__desc">{entry.summary}</p>
                {entry.caution ? <p className="downloads__warning">⚠ {entry.caution}</p> : null}
                <div className="catalog-card__foot num">
                  <span title={`${entry.id} · ${entry.quantization} · reliable context (RULER) ${entry.rulerSafeCtx} tokens`}>
                    {fitLabel} · remembers ~{Math.round((entry.rulerSafeCtx * 0.75) / 1000)}K words · free ({entry.license})
                  </span>
                  {installed ? (
                    <span className="pill pill--ok">Installed ✓</span>
                  ) : entry.manualUrl ? (
                    <a className="btn" href={entry.manualUrl} target="_blank" rel="noreferrer noopener">
                      Get the file ↗
                    </a>
                  ) : (
                    <button
                      type="button"
                      className={entry.id === recommended?.entry.id ? "btn btn--primary" : "btn"}
                      disabled={pending}
                      onClick={() => void triggerDownload(entry.id, "catalog")}
                    >
                      Download
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          {error && errorFrom === "catalog" ? (
            <p className="field__error" role="alert">
              {error}
            </p>
          ) : null}
        </details>
      ) : null}

      <details className="downloads__advanced">
      <summary>Advanced: download any model by its exact name</summary>
      <form className="downloads__form" onSubmit={submit} noValidate>
        <div className="field" style={{ flex: 1 }}>
          <label htmlFor={`dl-${provider}`}>Model name (tag)</label>
          <input
            id={`dl-${provider}`}
            value={name}
            placeholder="qwen3.8:27b or qwen3-embedding:0.6b"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error !== null && errorFrom === "form"}
            aria-describedby={`dl-help-${provider}${error && errorFrom === "form" ? ` dl-err-${provider}` : ""}`}
            onChange={(e) => (setName(e.target.value), setError(null))}
          />
          <span id={`dl-help-${provider}`} className="downloads__help">
            Find names on{" "}
            <a href={LIBRARY_URL} target="_blank" rel="noreferrer noopener">
              ollama.com/library
            </a>
            . Pick a size that fits your graphics card memory; 4-bit or 5-bit versions (Q4_K_M, Q5_K_M) are a good balance.
          </span>
          {error && errorFrom === "form" ? (
            <span id={`dl-err-${provider}`} className="field__error" role="alert">
              {error}
            </span>
          ) : null}
        </div>
        <button type="submit" className="btn btn--primary" disabled={pending || !name.trim()}>
          {pending ? "Starting…" : "Download"}
        </button>
      </form>
      </details>

      {mine.length > 0 ? (
        <ul className="downloads__list" aria-label="Downloads">
          {mine.map((d) => {
            const active = d.finishedAt === null;
            const fraction = d.totalBytes ? d.completedBytes / d.totalBytes : 0;
            return (
              <li key={d.id} className="downloads__item" data-status={d.status}>
                <div className="downloads__row">
                  <span className="downloads__name">{d.model}</span>
                  <span className="downloads__state num" role={active ? "status" : undefined}>
                    {downloadLine(d)}
                  </span>
                  {active ? (
                    <button type="button" className="btn btn--quiet" onClick={() => void api.cancelDownload(d.id).catch(() => undefined)} aria-label={`Cancel download of ${d.model}`}>
                      Cancel
                    </button>
                  ) : null}
                </div>
                {active ? (
                  <span className="vram downloads__bar" role="progressbar" aria-label={`Downloading ${d.model}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
                    <span style={{ transform: `scaleX(${fraction})` }} />
                  </span>
                ) : null}
                {d.warnings.map((w) => (
                  <p key={w} className="downloads__warning">
                    ⚠ {w}
                  </p>
                ))}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
