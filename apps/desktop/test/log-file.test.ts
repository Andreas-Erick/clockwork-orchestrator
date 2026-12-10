import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { errorFields, openLogFile } from "../src/log-file.ts";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const fresh = () => (dir = mkdtempSync(path.join(tmpdir(), "co-logs-")));

describe("desktop log file", () => {
  it("writes JSON lines in the server's schema, including error stacks and causes", () => {
    const log = openLogFile({ dir: fresh(), name: "clockwork", maxBytes: 1_000_000 });
    log.line("ERROR", "server_process_exited", { code: 1, err: errorFields(new Error("outer", { cause: new Error("inner") })) });
    const rec = JSON.parse(readFileSync(log.file, "utf8").trim()) as Record<string, unknown>;
    expect(rec).toMatchObject({ level: "ERROR", domain: "desktop", event: "server_process_exited", context: { code: 1, err: { message: "outer", cause: { message: "inner" } } } });
    expect(Number.isFinite(Date.parse(String(rec["timestamp"])))).toBe(true);
  });

  it("appends raw server output as it arrives", () => {
    const log = openLogFile({ dir: fresh(), name: "clockwork", maxBytes: 1_000_000 });
    log.write('{"event":"a"}\n');
    log.write(Buffer.from('{"event":"b"}\n'));
    expect(readFileSync(log.file, "utf8")).toBe('{"event":"a"}\n{"event":"b"}\n');
  });

  it("keeps the folder bounded: one active file and one rotated predecessor", () => {
    const log = openLogFile({ dir: fresh(), name: "clockwork", maxBytes: 100 });
    for (let i = 0; i < 50; i++) log.write(`line ${String(i).padStart(3, "0")} ${"x".repeat(20)}\n`); // ~1.5 KB total
    expect(readdirSync(dir).sort()).toEqual(["clockwork.1.log", "clockwork.log"]);
    for (const f of readdirSync(dir)) expect(readFileSync(path.join(dir, f)).byteLength).toBeLessThanOrEqual(100);
    expect(readFileSync(log.file, "utf8")).toContain("line 049"); // the newest line is never the one dropped
  });

  it("rotates an oversized log left over from a previous run when it opens", () => {
    fresh();
    writeFileSync(path.join(dir, "clockwork.log"), "old\n".repeat(100));
    const log = openLogFile({ dir, name: "clockwork", maxBytes: 100 });
    log.line("INFO", "desktop_started");
    expect(readFileSync(path.join(dir, "clockwork.1.log"), "utf8")).toBe("old\n".repeat(100));
    expect(readFileSync(log.file, "utf8")).toMatch(/desktop_started/);
  });

  it("mirrors to the terminal in dev and never throws when the disk write fails", () => {
    const mirrored: string[] = [];
    const log = openLogFile({ dir: fresh(), name: "clockwork", maxBytes: 1_000, mirror: (c) => mirrored.push(String(c)) });
    rmSync(dir, { recursive: true, force: true }); // the folder vanishes under us
    expect(() => log.line("WARN", "hotkey_unavailable")).not.toThrow();
    expect(mirrored.join("")).toMatch(/hotkey_unavailable/);
  });
});
