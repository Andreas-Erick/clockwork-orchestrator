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
