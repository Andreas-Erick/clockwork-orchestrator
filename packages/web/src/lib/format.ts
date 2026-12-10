const bytesFmt = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
// UI copy is English, so relative-time words are too ("Last scanned 1 minute ago", not "Last scanned vor 1 Minute").
// Numbers keep the system locale (decimal comma etc.).
const relFmt = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined) return "—";
  if (bytes >= 1e9) return `${bytesFmt.format(bytes / 1e9)} GB`;
  if (bytes >= 1e6) return `${bytesFmt.format(bytes / 1e6)} MB`;
  return `${bytesFmt.format(bytes / 1e3)} KB`;
}

export function formatGb(mb: number): string {
  return bytesFmt.format(mb / 1024);
}

export function formatSeconds(ms: number): string {
  return `${bytesFmt.format(ms / 1000)} s`;
}

export function formatCtx(tokens: number | undefined): string {
  if (!tokens) return "—";
  return tokens >= 1024 ? `${Math.round(tokens / 1024)}K` : String(tokens);
}

export function formatRelative(iso: string, now = Date.now()): string {
  const diffSec = Math.round((Date.parse(iso) - now) / 1000);
  // Intl throws a RangeError on NaN, which would take down the whole view rendering it.
  if (!Number.isFinite(diffSec)) return "—";
  const abs = Math.abs(diffSec);
  if (abs < 60) return relFmt.format(diffSec, "second");
  if (abs < 3600) return relFmt.format(Math.round(diffSec / 60), "minute");
  if (abs < 86_400) return relFmt.format(Math.round(diffSec / 3600), "hour");
  return relFmt.format(Math.round(diffSec / 86_400), "day");
}

export const isMac = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
export const modKey = isMac ? "⌘" : "Ctrl";
