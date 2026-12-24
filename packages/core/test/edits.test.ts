import { describe, expect, it } from "vitest";
import { applyEdits, chunkForEdits, locateEdits } from "../src/edits.ts";

describe("text whose accents are stored as separate characters", () => {
  const typed = "Nous avons étudiés le café hier.";
  const fix = { find: typed, replace: "Nous avons étudié le café hier.", reason: "accord" };
  it("gets the same edits as text that stores them together, and nothing else changes", () => {
    const text = typed.normalize("NFD");
    const { edits, dropped } = locateEdits(text, 0, [fix], "p0");
    expect(dropped).toBe(0);
    expect(edits.map((e) => e.original)).toEqual(["étudiés".normalize("NFD")]);
    expect(applyEdits(text, edits).normalize("NFC")).toBe(fix.replace);
  });
  it("offers no edit that only stores the accents differently", () => {
    expect(locateEdits(typed.normalize("NFD"), 0, [{ ...fix, replace: typed }], "p0")).toEqual({ edits: [], dropped: 1 });
  });
});

const TEXT = "Their going to the store. The store are open late.\n\nIt was very very good.";

describe("suggested edits", () => {
  it("places proposals by their exact text, in order, and applies only the accepted ones", () => {
    const { edits, dropped } = locateEdits(
      TEXT,
      0,
      [
        { find: "Their going", replace: "They're going", reason: "wrong word" },
        { find: "The store are", replace: "The store is", reason: "agreement" },
        { find: "very very", replace: "very", reason: "repetition" },
      ],
      "p0",
    );
    expect(dropped).toBe(0);
    // Each proposal is narrowed to the words that change.
    expect(edits.map((e) => [e.start, e.original, e.replace])).toEqual([
      [0, "Their", "They're"],
      [36, "are", "is"],
      [63, " very", ""],
    ]);
    expect(applyEdits(TEXT, edits)).toBe("They're going to the store. The store is open late.\n\nIt was very good.");
    expect(applyEdits(TEXT, [edits[1]!])).toBe("Their going to the store. The store is open late.\n\nIt was very very good.");
    expect(applyEdits(TEXT, [])).toBe(TEXT);
  });

  it("drops proposals that aren't in the text, change nothing, or overlap a kept one", () => {
    const { edits, dropped } = locateEdits(
      TEXT,
      0,
      [
        { find: "The store are open", replace: "The store is open", reason: "a" },
        { find: "store are", replace: "store is", reason: "overlaps the first" },
        { find: "nowhere in the text", replace: "x", reason: "b" },
        { find: "late.", replace: "late.", reason: "no change" },
      ],
      "p0",
    );
    expect(edits.map((e) => e.original)).toEqual(["are"]);
    expect(dropped).toBe(3);
  });

  it("matches across different whitespace, and shifts offsets for a later chunk", () => {
    const { edits } = locateEdits("It was very\nvery good.", 100, [{ find: "very very", replace: "very", reason: "r" }], "p1");
    // Found despite the line break, then narrowed to deleting the repeated word.
    expect(edits).toMatchObject([{ id: "p1-0", start: 111, end: 116, original: "\nvery", replace: "" }]);
  });

  it("splits long text at paragraph breaks and keeps every character", () => {
    const para = `${"word ".repeat(300).trim()}.`;
    const text = [para, para, para].join("\n\n");
    const chunks = chunkForEdits(text, 2_000);
    expect(chunks.map((c) => c.text).join("")).toBe(text);
    expect(chunks.every((c) => c.text.length <= 2_000)).toBe(true);
    expect(chunks[1]!.start).toBe(chunks[0]!.text.length);
    expect(chunks[0]!.text.endsWith("\n\n")).toBe(true);
    expect(chunkForEdits("x".repeat(4_500), 2_000).map((c) => c.text.length)).toEqual([2_000, 2_000, 500]);
  });
});

describe("splitting a long suggested edit", () => {
  it("turns a rewritten sentence into word-level edits that still apply to the same result", () => {
    const text = "Their going tomorow, but the report are not finished.";
    const fixed = "They're going tomorrow, but the report isn't finished.";
    const { edits } = locateEdits(text, 10, [{ find: text, replace: fixed, reason: "grammar" }], "p0");
    expect(edits.map((e) => [e.original, e.replace])).toEqual([
      ["Their", "They're"],
      ["tomorow,", "tomorrow,"],
      ["are not", "isn't"],
    ]);
    expect(edits.every((e) => e.reason === "grammar")).toBe(true);
    expect(applyEdits(`${"x".repeat(10)}${text}`, edits)).toBe(`${"x".repeat(10)}${fixed}`);
  });

  it("keeps changes split only by a space together, splits those a word apart, and leaves a one-word edit alone", () => {
    const together = locateEdits("a b c d", 0, [{ find: "a b c d", replace: "x y c d", reason: "r" }], "p0").edits;
    expect(together.map((e) => [e.original, e.replace])).toEqual([["a b", "x y"]]);
    const apart = locateEdits("a b c d", 0, [{ find: "a b c d", replace: "x b y d", reason: "r" }], "p0").edits;
    expect(apart.map((e) => [e.original, e.replace])).toEqual([["a", "x"], ["c", "y"]]);
    expect(locateEdits("very very good", 0, [{ find: "very very", replace: "very", reason: "r" }], "p0").edits).toHaveLength(1);
  });
});

it("places an edit the model lists after a later one", () => {
  const { edits, dropped } = locateEdits(TEXT, 0, [{ find: "very very", replace: "very", reason: "r" }, { find: "Their going", replace: "They're going", reason: "r" }], "p0");
  expect(dropped).toBe(0);
  expect(applyEdits(TEXT, edits)).toBe("They're going to the store. The store are open late.\n\nIt was very good.");
});
