import { describe, expect, it } from "vitest";
import type { VoiceState } from "@co/core";
import { stylePill, styleSummary, voiceReadiness } from "../src/lib/style-view.ts";

describe("My voice receipt and readiness", () => {
  it("is green only when in the user's voice with no stock phrasing left", () => {
    expect(stylePill({ phrasesFound: [], repaired: false, voiceApplied: true })).toEqual({ label: "In your voice ✓", ok: true });
    expect(stylePill({ phrasesFound: [], repaired: true, voiceApplied: true })).toEqual({ label: "Rewrote stock phrasing ✓", ok: true });
    expect(stylePill({ phrasesFound: ["delve"], repaired: true, voiceApplied: true })).toEqual({ label: "1 stock phrase left", ok: false });
    expect(stylePill({ phrasesFound: [], repaired: false, voiceApplied: false })).toEqual({ label: "Not in your voice yet", ok: false });
    expect(styleSummary({ phrasesFound: ["delve", "seamless"], repaired: true, voiceApplied: true })).toBe('Written in your voice. Still uses "delve", "seamless" after one rewrite.');
  });

  it("says how much more writing is needed", () => {
    const sample = (id: string): VoiceState["samples"][number] => ({ id, kind: "email", text: "x", source: "pasted", createdAt: "2026-12-12T00:00:00.000Z" });
    const state = (words: number, ready: boolean): VoiceState => ({
      samples: [sample("00000000-0000-4000-8000-000000000001"), sample("00000000-0000-4000-8000-000000000002")],
      stats: {
        samples: 2,
        words,
        avgSentenceWords: 12,
        sentenceWordsStdev: 5,
        contractionsPer100: 2,
        exclamationsPer100Sentences: 0,
        questionsPer100Sentences: 0,
        dashesPer100Sentences: 0,
        avgParagraphSentences: 2,
        spelling: "unclear",
        greetings: [],
        signOffs: [],
        usesEmoji: false,
      },
      rules: [],
      description: "",
      ready,
    });
    expect(voiceReadiness({ samples: [], stats: null, rules: [], description: "", ready: false })).toMatch(/^No samples yet/);
    expect(voiceReadiness(state(120, false))).toBe("2 samples, 120 words. About 180 more words would make it reliable.");
    expect(voiceReadiness(state(1500, true))).toBe("2 samples, 1,500 words. Enough to go on.");
  });
});
