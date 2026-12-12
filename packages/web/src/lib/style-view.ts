import type { IntelligenceReceipt, VoiceState } from "@co/core";

type StyleCheck = NonNullable<IntelligenceReceipt["styleCheck"]>;

/** The receipt chip for a "My voice" reply. */
export function stylePill(c: StyleCheck): { label: string; ok: boolean } {
  if (c.phrasesFound.length > 0) return { label: `${c.phrasesFound.length} stock phrase${c.phrasesFound.length === 1 ? "" : "s"} left`, ok: false };
  if (!c.voiceApplied) return { label: "Not in your voice yet", ok: false };
  return { label: c.repaired ? "Rewrote stock phrasing ✓" : "In your voice ✓", ok: true };
}

export function styleSummary(c: StyleCheck): string {
  const voice = c.voiceApplied ? "Written in your voice." : "No writing samples yet, so this isn't in your voice: add some under Your voice.";
  if (c.phrasesFound.length > 0) return `${voice} Still uses ${c.phrasesFound.map((p) => `"${p}"`).join(", ")}${c.repaired ? " after one rewrite" : ""}.`;
  return `${voice} ${c.repaired ? "Stock phrasing was found and rewritten." : "No stock phrasing found."}`;
}

/** One line on how much writing the profile rests on. */
export function voiceReadiness(s: VoiceState): string {
  if (!s.stats) return "No samples yet. Paste a few emails or paragraphs you wrote, or import your recent sent emails.";
  const words = s.stats.words;
  const base = `${s.samples.length} sample${s.samples.length === 1 ? "" : "s"}, ${words.toLocaleString("en-US")} words.`;
  return s.ready ? `${base} Enough to go on.` : `${base} About ${Math.max(0, 300 - words)} more words would make it reliable.`;
}
