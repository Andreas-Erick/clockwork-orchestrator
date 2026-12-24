import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { sandboxCommand, SANDBOX_NET_LOCKDOWN, runPalJs, runPalSql, verifyFencedCodeBlocks } from "../src/pal.ts";

describe("air-gapped PAL JavaScript sandbox", () => {
  const signal = new AbortController().signal;

  it("computes exact multi-step decimal expressions and captures console.log", async () => {
    const code = `
      const a = 17 * 189.40 * (1 - 0.075);
      const b = 23 * 247.85 * (1 - 0.1225);
      const c = 6 * 312.50;
      const total = ((a + b + c) * 1.19).toFixed(2);
      console.log("subtotal_vat:", total);
      return Number(total);
    `;
    const res = await runPalJs(code, signal);
    expect(res.ok).toBe(true);
    expect(res.output).toContain("11728.10");
  });

  it.each([
    ["typeof process !== 'undefined' ? process.env : 'isolated'", "isolated"],
    ["typeof require !== 'undefined' ? require('fs') : 'no-require'", "no-require"],
    ["typeof fetch !== 'undefined' ? 'has-fetch' : 'no-fetch'", "no-fetch"],
  ])("denies host capabilities inside the sandbox: %s", async (exploit, expected) => {
    const res = await runPalJs(exploit, signal);
    expect(res).toMatchObject({ ok: true });
    expect(res.output.trim()).toBe(expected);
  });

  it("cannot reach the host realm through constructors (vm escape, SEC-01)", async () => {
    for (const exploit of [
      "Object.constructor('return process')().pid",
      "this.constructor.constructor('return process')().pid",
      "console.log.constructor('return process')().pid",
      "Array.constructor('return process')().getBuiltinModule('node:child_process').execSync('whoami')",
    ]) {
      const res = await runPalJs(exploit, signal);
      expect(res.ok, exploit).toBe(false);
      expect(res.output).toMatch(/Code generation from strings disallowed/);
    }
  });

  it("terminates infinite loops deterministically without hanging the server", async () => {
    const res = await runPalJs("while (true) {}", signal, 250);
    expect(res.ok).toBe(false);
    expect(res.output).toMatch(/Timed out|Script execution timed out/i);
  });
});

describe("air-gapped PAL SQLite sandbox", () => {
  it("loads inline CSV data into :memory: SQLite and runs relational aggregations", async () => {
    const res = await runPalSql({
      csvName: "sales",
      csvData: "region,units,price\nEU,12,45.5\nUS,8,50.0\nEU,5,45.5",
      query: "SELECT region, SUM(units) AS total_units, ROUND(SUM(units * price), 2) AS revenue FROM sales GROUP BY region ORDER BY revenue DESC",
    });
    expect(res.ok).toBe(true);
    const rows = JSON.parse(res.output) as { region: string; total_units: number; revenue: number }[];
    expect(rows).toEqual([
      { region: "EU", total_units: 17, revenue: 773.5 },
      { region: "US", total_units: 8, revenue: 400 },
    ]);
  });

  it("blocks ATTACH DATABASE and extension loading attempts", async () => {
    const res = await runPalSql({ query: "ATTACH DATABASE 'C:/secret.db' AS s; SELECT * FROM s.users;" });
    expect(res.ok).toBe(false);
    expect(res.output).toMatch(/disabled/);
  });

  it("cannot write files with VACUUM INTO, even when the keyword check is bypassed (SEC-02)", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "co-pal-"));
    try {
      const target = path.join(dir, "out.bat").replace(/\\/g, "/");
      const direct = await runPalSql({ query: `CREATE TABLE t(x); VACUUM INTO '${target}'` });
      expect(direct.ok).toBe(false);
      // `pragma_table_info` slips past the \bPRAGMA\b pre-check, so this proves the in-sandbox authorizer denies it.
      const viaVerifier = await verifyFencedCodeBlocks("```sql\nCREATE TABLE t(x); INSERT INTO t VALUES (1); SELECT * FROM pragma_table_info('t');\n```");
      expect(viaVerifier.errors).toHaveLength(1);
      expect(existsSync(path.join(dir, "out.bat"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps JSON keys that need sanitizing to the right column", async () => {
    const res = await runPalSql({ jsonRows: [{ "unit price": 2, "2023": 5 }], query: "SELECT unit_price * _2023 AS v FROM rows" });
    expect(res.ok).toBe(true);
    expect(JSON.parse(res.output)).toEqual([{ v: 10 }]);
  });

  it("kills runaway SQL without blocking the server's event loop (SEC-03)", async () => {
    let ticks = 0;
    const interval = setInterval(() => ticks++, 50);
    try {
      const res = await runPalSql({ query: "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c" });
      expect(res.ok).toBe(false);
      expect(res.output).toMatch(/Timed out/);
      expect(ticks).toBeGreaterThan(20);
    } finally {
      clearInterval(interval);
    }
  }, 15_000);
});

describe("extrinsic fenced code verifier", () => {
  it("passes valid JSON, JS, and self-contained SQL blocks and catches syntax defects", async () => {
    const good = [
      "```json\n{\"ok\": true, \"items\": [1, 2, 3]}\n```",
      "```js\nexport function add(a, b) { return a + b; }\n```",
      "```sql\nCREATE TABLE t(x INT); INSERT INTO t VALUES (7); SELECT x * 6 AS ans FROM t;\n```",
    ].join("\n\n");
    const okReport = await verifyFencedCodeBlocks(good);
    expect(okReport.checkedBlocks).toBe(3);
    expect(okReport.errors).toEqual([]);

    const bad = "Here is JSON:\n```json\n{\"broken\": [1, 2, }\n```";
    const badReport = await verifyFencedCodeBlocks(bad);
    expect(badReport.checkedBlocks).toBe(1);
    expect(badReport.errors).toHaveLength(1);
    expect(badReport.errors[0]?.lang).toBe("json");
  });
});

describe("PAL sandbox network lockdown", () => {
  it("leaves code that escaped the inner context no socket, HTTP, DNS or fetch", async () => {
    let connections = 0;
    const server = createServer((sock) => {
      connections++;
      sock.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    // Simulates the worst case: attacker code running in the child realm itself, after the lockdown.
    const probe = `
      const out = [];
      const tryIt = (name, fn) => { try { fn(); out.push(name + ":open"); } catch { out.push(name + ":blocked"); } };
      tryIt("net", () => require("node:net").connect(${port}, "127.0.0.1"));
      tryIt("socket", () => new (require("node:net").Socket)().connect(${port}, "127.0.0.1"));
      tryIt("http", () => require("node:http").get("http://127.0.0.1:${port}/"));
      tryIt("dns", () => require("node:dns").lookup("example.com", () => {}));
      tryIt("reassign", () => { "use strict"; require("node:net").connect = () => 1; });
      out.push("fetch:" + typeof fetch);
      process.stdout.write(out.join(","));
    `;
    const output = await new Promise<string>((resolve) => {
      const child = spawn(process.execPath, ["--permission", "-e", `"use strict";${SANDBOX_NET_LOCKDOWN}${probe}`], { env: {}, windowsHide: true });
      let text = "";
      child.stdout.on("data", (d: Buffer) => (text += d.toString()));
      child.on("close", () => resolve(text));
    });
    await new Promise((r) => setTimeout(r, 200));
    server.close();
    expect(output).toBe("net:blocked,socket:blocked,http:blocked,dns:blocked,reassign:blocked,fetch:undefined");
    expect(connections).toBe(0);
  });
});

describe("compute_sql input shapes", () => {
  it("de-duplicates CSV headers that collide after sanitizing (SQLite names ignore case)", async () => {
    const res = await runPalSql({ query: "SELECT * FROM data", csvData: "Name,name,Q1 %,Q1 #\n1,2,3,4" });
    expect(res.ok, res.output).toBe(true);
    expect(JSON.parse(res.output)).toEqual([{ Name: 1, name_2: 2, Q1__: 3, Q1___2: 4 }]);
  });

  it("keeps a quoted cell with a line break in one row", async () => {
    const res = await runPalSql({ query: "SELECT note, n FROM data", csvData: 'note,n\n"line one\nline two",7\nplain,8' });
    expect(res.ok, res.output).toBe(true);
    expect(JSON.parse(res.output)).toEqual([
      { note: "line one\nline two", n: 7 },
      { note: "plain", n: 8 },
    ]);
  });

  it("keeps JSON keys that sanitize to the same name as separate columns", async () => {
    const res = await runPalSql({ query: "SELECT a_b, a_b_2 FROM rows", jsonRows: [{ "a b": 1, a_b: 2 }] });
    expect(res.ok, res.output).toBe(true);
    expect(JSON.parse(res.output)).toEqual([{ a_b: 1, a_b_2: 2 }]);
  });
});

describe("the sandbox process itself", () => {
  it("gives code that escaped the inner context no files, programs, network or environment", async () => {
    const probe = `;{
      const tried = [];
      const attempt = (name, fn) => { try { fn(); tried.push(name + ":open"); } catch { tried.push(name + ":blocked"); } };
      attempt("read", () => require("node:fs").readFileSync(process.execPath));
      attempt("program", () => require("node:child_process").spawnSync(process.execPath, ["-v"]));
      attempt("net", () => require("node:net").connect(9, "127.0.0.1"));
      process.stdout.write(tried.join(",") + ",env:" + Object.keys(process.env).includes("CO_PAL_PROBE"));
      process.exit(0);
    }`;
    process.env["CO_PAL_PROBE"] = "1";
    try {
      const { file, args, env } = sandboxCommand();
      const child = spawn(file, [...args.slice(0, -1), args.at(-1)! + probe], { env, windowsHide: true });
      let out = "";
      child.stdout.on("data", (d: Buffer) => (out += d.toString()));
      await new Promise((r) => child.on("close", r));
      expect(out).toBe("read:blocked,program:blocked,net:blocked,env:false");
    } finally {
      delete process.env["CO_PAL_PROBE"];
    }
  });

  it("stops at once when the run is cancelled", async () => {
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 100);
    const started = Date.now();
    expect(await runPalJs("while (true) {}", ac.signal, 5_000)).toMatchObject({ ok: false, output: "Execution cancelled" });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
