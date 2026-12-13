import { describe, expect, it } from "vitest";
import { applyEdits, chunkForEdits, locateEdits } from "../src/edits.ts";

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
    expect(edits.map((e) => [e.start, e.original])).toEqual([
      [0, "Their going"],
      [26, "The store are"],
      [59, "very very"],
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
    expect(edits.map((e) => e.original)).toEqual(["The store are open"]);
    expect(dropped).toBe(3);
  });

  it("matches across different whitespace, and shifts offsets for a later chunk", () => {
    const { edits } = locateEdits("It was very\nvery good.", 100, [{ find: "very very", replace: "very", reason: "r" }], "p1");
    expect(edits).toMatchObject([{ id: "p1-0", start: 107, end: 116, original: "very\nvery" }]);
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
