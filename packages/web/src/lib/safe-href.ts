const ALLOWED = new Set(["http:", "https:", "mailto:"]);

/** Only http(s) and mailto links from model output become clickable; everything else stays text. */
export function safeHref(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    return ALLOWED.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
