import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { classifyToolRisk } from "@co/core";
import { TOOLS, fsEdit, fsRead, fsSearch, scrubbedEnv, truncate } from "../src/tools.ts";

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
