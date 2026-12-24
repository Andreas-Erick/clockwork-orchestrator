import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyToolRisk } from "@co/core";
import { TOOLS, fsEdit, fsRead, fsSearch, scoutWorkspace, scrubbedEnv, truncate } from "../src/tools.ts";

const ws = realpathSync.native(mkdtempSync(path.join(tmpdir(), "co-tools-")));
mkdirSync(path.join(ws, "src"));
writeFileSync(path.join(ws, "src", "app.ts"), "const token = readConfig();\nexport const x = 1;\n");
writeFileSync(path.join(ws, ".env"), "API_TOKEN=sk-live-secret\n");
writeFileSync(path.join(ws, "src", "evil.txt"), "a".repeat(40) + "!\n");
afterAll(() => rmSync(ws, { recursive: true, force: true }));
const ctx = { rootReal: ws, readOnly: true, signal: new AbortController().signal };

describe("fs_search / fs_read containment", () => {
  it("never reads or searches credential files ([SEC-06])", async () => {
    await expect(fsRead.run(fsRead.input.parse({ path: ".env" }), ctx)).rejects.toMatchObject({ code: "forbidden" });
    const out = await fsSearch.run(fsSearch.input.parse({ query: "TOKEN" }), ctx);
    expect(out).toContain("src/app.ts:1");
    expect(out).not.toContain("sk-live-secret");
  });

  it("kills a catastrophic regex without freezing the event loop ([SEC-05])", async () => {
    let ticks = 0;
    const interval = setInterval(() => ticks++, 50);
    try {
      const started = Date.now();
      await expect(fsSearch.run(fsSearch.input.parse({ query: "^(a+)+$", regex: true, path: "src" }), ctx)).rejects.toMatchObject({ code: "timeout" });
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(ticks).toBeGreaterThan(10);
    } finally {
      clearInterval(interval);
    }
  });

  it("skips Python packages installed for a container folder", async () => {
    mkdirSync(path.join(ws, ".container-python", "lib"), { recursive: true });
    writeFileSync(path.join(ws, ".container-python", "lib", "six.py"), "export const x = 'library';\n");
    const found = await fsSearch.run(fsSearch.input.parse({ query: "export const x" }), ctx);
    expect(found).toContain("src/app.ts:2");
    expect(found).not.toContain("six.py");
    expect(await scoutWorkspace(ws, ctx.signal)).not.toContain(".container-python");
  });

  it("still finds regex matches", async () => {
    expect(await fsSearch.run(fsSearch.input.parse({ query: "export\\s+const\\s+\\w+", regex: true }), ctx)).toContain("src/app.ts:2");
  });
});

describe("scrubbedEnv", () => {
  it("passes only what programs need to run, never secrets", () => {
    const env = { Path: "C:\\bin", SystemRoot: "C:\\Windows", TEMP: "C:\\t", CO_TOKEN: "secret", OPENAI_API_KEY: "k", AWS_SECRET_ACCESS_KEY: "a", GITHUB_TOKEN: "g", OLLAMA_HOST: "0.0.0.0" };
    expect(scrubbedEnv(env)).toEqual({ Path: "C:\\bin", SystemRoot: "C:\\Windows", TEMP: "C:\\t" });
  });
});

describe("truncate", () => {
  it("keeps short text and marks how much was cut from long text", () => {
    expect(truncate("abc", 5)).toBe("abc");
    expect(truncate("abcdefgh", 5)).toBe("abcde\n… [3 more characters cut]");
  });
});

describe("tool risk classification", () => {
  it("every registered tool declares the same trifecta flags the plan-risk check uses", () => {
    for (const [name, tool] of Object.entries(TOOLS)) {
      expect({ ingestsUntrusted: tool.ingestsUntrusted, egress: tool.egress }, name).toEqual(classifyToolRisk(name));
    }
  });
});

describe("fs_edit replacement text", () => {
  it("writes $-patterns literally instead of interpreting them ($$, $&, $', $`)", async () => {
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "co-edit-")));
    try {
      writeFileSync(path.join(dir, "price.js"), "const label = OLD;\n");
      const editCtx = { rootReal: dir, readOnly: false, signal: new AbortController().signal };
      const replacement = "`$${price}` a$$b $& $' $` $1";
      await fsEdit.run(fsEdit.input.parse({ path: "price.js", target: "OLD", replacement }), editCtx);
      expect(readFileSync(path.join(dir, "price.js"), "utf8")).toBe(`const label = ${replacement};\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("fs_read line ranges", () => {
  writeFileSync(path.join(ws, "src", "ten.txt"), Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join("\n"));
  const read = (startLine?: number, endLine?: number) => fsRead.run(fsRead.input.parse({ path: "src/ten.txt", startLine, endLine }), ctx);

  it.each([
    [3, 5, "Lines 3-5 of 10:\n3: l3\n4: l4\n5: l5"], // 1-based and inclusive
    [9, 99, "Lines 9-10 of 10:\n9: l9\n10: l10"], // clamped to end of file
    [7, 2, "Lines 7-7 of 10:\n7: l7"], // an inverted range collapses to the start line
    [1, 1, "Lines 1-1 of 10:\n1: l1"],
  ])("startLine %i, endLine %i", async (start, end, expected) => {
    expect(await read(start, end)).toBe(expected);
  });

  it("defaults to a 200-line window from the start line", async () => {
    const big = Array.from({ length: 500 }, (_, i) => `r${i + 1}`).join("\n");
    writeFileSync(path.join(ws, "src", "big.txt"), big);
    const out = await fsRead.run(fsRead.input.parse({ path: "src/big.txt", startLine: 11 }), ctx);
    expect(out.split("\n")[0]).toBe("Lines 11-210 of 500:");
    expect(out.split("\n").at(-1)).toBe("210: r210");
  });
});

describe("fs_edit targets", () => {
  const withFile = async (content: string, fn: (dir: string, editCtx: typeof ctx) => Promise<void>) => {
    const dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "co-edit-")));
    try {
      writeFileSync(path.join(dir, "w.ts"), content);
      await fn(dir, { rootReal: dir, readOnly: false, signal: new AbortController().signal });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("edits a CRLF file from an LF target and keeps the CRLF line endings", () =>
    withFile("a\r\nOLD\r\nc\r\n", async (dir, editCtx) => {
      await fsEdit.run(fsEdit.input.parse({ path: "w.ts", target: "OLD\nc", replacement: "NEW\nc" }), editCtx);
      expect(readFileSync(path.join(dir, "w.ts"), "utf8")).toBe("a\r\nNEW\r\nc\r\n");
    }));

  it.each([
    ["an exact target", "x = 1;\ny = 2;\nx = 1;\n"],
    ["a line-ending-normalized target", "x = 1;\r\ny = 2;\r\nx = 1;\r\n"],
  ])("refuses %s that matches more than one place, and leaves the file untouched", (_label, content) =>
    withFile(content, async (dir, editCtx) => {
      const target = content.includes("\r") ? "x = 1;\n" : "x = 1;";
      await expect(fsEdit.run(fsEdit.input.parse({ path: "w.ts", target, replacement: "x = 9;" }), editCtx)).rejects.toMatchObject({
        code: "validation_failed",
        message: expect.stringMatching(/more than one place/),
      });
      expect(readFileSync(path.join(dir, "w.ts"), "utf8")).toBe(content);
    }));
});

it("fs_search and the repo scout don't follow a link out of the folder", async () => {
  const outside = realpathSync.native(mkdtempSync(path.join(tmpdir(), "co-outside-")));
  writeFileSync(path.join(outside, "private.txt"), "export const x = 'outside';\n");
  symlinkSync(outside, path.join(ws, "linked"), "junction");
  try {
    expect(await fsSearch.run(fsSearch.input.parse({ query: "export const x" }), ctx)).not.toContain("private.txt");
    expect(await scoutWorkspace(ws, ctx.signal)).not.toContain("private.txt");
  } finally {
    rmSync(path.join(ws, "linked"));
    rmSync(outside, { recursive: true, force: true });
  }
});
