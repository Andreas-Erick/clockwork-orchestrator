import type { ReceiptTimings } from "@co/core";

export interface TimingSegment {
  readonly key: "queue" | "load" | "prefill" | "decode" | "tools";
  readonly label: string;
  readonly ms: number;
  readonly color: string;
}

/** Receipt complications in display order. Zero-time parts are left out so a quick reply shows only what mattered. */
export function timingSegments(t: ReceiptTimings): TimingSegment[] {
  const all: TimingSegment[] = [
    { key: "queue", label: "Queue", ms: t.queueMs, color: "var(--ink-2)" },
    { key: "load", label: "Model load", ms: t.swapMs, color: "var(--warn)" },
    { key: "prefill", label: "Reading prompt", ms: t.prefillMs, color: "var(--accent)" },
    { key: "decode", label: "Writing", ms: t.decodeMs, color: "var(--ok)" },
    { key: "tools", label: "Tools", ms: t.toolMs, color: "var(--ink-1)" },
  ];
  // Under 1 ms is rounding noise (an idle queue), not a part of the answer's time.
  return all.filter((s) => Number.isFinite(s.ms) && s.ms >= 1);
}

/** "850 ms", "1.2 s", "2 min 5 s". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const totalSec = Math.round(ms / 1000);
  return `${Math.floor(totalSec / 60)} min ${totalSec % 60} s`;
}

/** "3,400 prompt tokens (3,000 reused from cache)", or undefined when the engine reported no prompt size. */
export function promptTokensNote(t: ReceiptTimings): string | undefined {
  if (t.promptTokens === undefined) return undefined;
  const base = `${t.promptTokens.toLocaleString()} prompt tokens`;
  return t.cachedPromptTokens ? `${base} (${t.cachedPromptTokens.toLocaleString()} reused from cache)` : base;
}
