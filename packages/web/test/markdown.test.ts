import { describe, expect, it } from "vitest";
import { parseBlocks, renderInline } from "../src/lib/markdown.tsx";

describe("markdown renderer under hostile model output", () => {
  it("renders a 50,000-backtick run instantly instead of hanging the UI", () => {
    const started = performance.now();
    const nodes = renderInline(`x${"`".repeat(50_000)}`);
    // The linear path takes ~5 ms; the backtracking regression takes minutes. A loose budget still separates them
    // by orders of magnitude without flaking on a loaded 2-vCPU CI runner.
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(nodes).toHaveLength(1); // plain text: no code span
  });

  it("still renders normal code spans, including ones that contain backticks", () => {
    expect(renderInline("a `b` c")).toHaveLength(3);
    expect(renderInline("``a`b``")).toHaveLength(1);
  });

  it("parses an unclosed fence to the end of input without looping", () => {
    const blocks = parseBlocks("intro\n```ts\nconst a = 1;\n".repeat(200));
    expect(blocks.length).toBeGreaterThan(0);
  });
});

describe("tables and numbered lists", () => {
  it("reads a table, with escaped bars and missing cells, and the text around it", () => {
    expect(parseBlocks("Before\n| Model | Size |\n|---|:---:|\n| a\\|b | 8 GB |\n| c |\n\nAfter")).toEqual([
      { kind: "para", text: "Before" },
      { kind: "table", head: ["Model", "Size"], rows: [["a|b", "8 GB"], ["c"]] },
      { kind: "para", text: "After" },
    ]);
  });

  it("leaves a sentence with a bar and a line of dashes alone", () => {
    expect(parseBlocks("this | that\nand more").map((b) => b.kind)).toEqual(["para"]);
    expect(parseBlocks("this | that\n-----").map((b) => b.kind)).toEqual(["para"]);
  });

  it("keeps the numbers of a list whose items are set apart", () => {
    expect(parseBlocks("1. a\n\n2. b\n\n3. c").map((b) => (b.kind === "list" ? b.start : b.kind))).toEqual([1, 2, 3]);
  });

  it("reads 50,000 spaces under a bar at once", () => {
    const started = performance.now();
    parseBlocks(`a | b\n${" ".repeat(50_000)}x`);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
