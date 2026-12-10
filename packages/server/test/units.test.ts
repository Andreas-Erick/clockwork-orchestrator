import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ConfigError, ensureLocalToken, loadConfig } from "../src/config.ts";
import { tempDir } from "./harness.ts";
import { createLogger, redact } from "../src/log.ts";
import { parseNvidiaSmi } from "../src/gpu.ts";
import { fitHistory, titleFrom } from "../src/chat.ts";
import type { StoredMessage } from "@co/core";

describe("config", () => {
  it("makes a long random local token once and reuses it across restarts", async () => {
    const dir = path.join(tempDir("co-cfg-"), "data");
    const first = await ensureLocalToken(dir);
    expect(first).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(readFileSync(path.join(dir, "local-token"), "utf8").trim()).toBe(first);
    expect(await ensureLocalToken(dir)).toBe(first);
    writeFileSync(path.join(dir, "local-token"), "short\n");
    expect(await ensureLocalToken(dir)).not.toBe("short");
    expect(loadConfig({}, "C:/x").loopbackAuth).toBe("token");
    expect(loadConfig({ CO_LOOPBACK_AUTH: "off" }, "C:/x").loopbackAuth).toBe("off");
  });

  it("defaults to loopback without a token", () => {
    const c = loadConfig({}, "C:/x");
    expect(c).toMatchObject({ host: "127.0.0.1", port: 4317, isLoopback: true, token: undefined });
  });
  it("refuses a LAN bind without a token, and short tokens", () => {
    expect(() => loadConfig({ CO_HOST: "0.0.0.0" }, ".")).toThrow(ConfigError);
    expect(() => loadConfig({ CO_HOST: "0.0.0.0", CO_TOKEN: "short" }, ".")).toThrow(/16 characters/);
    expect(loadConfig({ CO_HOST: "0.0.0.0", CO_TOKEN: "x".repeat(24) }, ".").isLoopback).toBe(false);
  });
  it("rejects a non-numeric port with a readable message", () => {
    expect(() => loadConfig({ CO_PORT: "abc" }, ".")).toThrow(/CO_PORT/);
  });
});

describe("log redaction", () => {
  it("masks secret keys at any depth but keeps token counts", () => {
    expect(redact({ a: { password: "p", apiKey: "k", authorization: "Bearer x", nested: [{ token: "t" }] }, promptTokens: 5, completionTokens: 7 })).toEqual({
      a: { password: "[REDACTED]", apiKey: "[REDACTED]", authorization: "[REDACTED]", nested: [{ token: "[REDACTED]" }] },
      promptTokens: 5,
      completionTokens: 7,
    });
  });
  it("keeps Error cause chains", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "info", domain: "t", write: (l) => lines.push(l) });
    log.error("boom", { err: new Error("outer", { cause: new Error("inner") }) });
    log.debug("hidden");
    expect(lines).toHaveLength(1);
    const rec = JSON.parse(lines[0]!) as { level: string; event: string; context: { err: { message: string; cause: { message: string } } } };
    expect(rec).toMatchObject({ level: "ERROR", event: "boom", context: { err: { message: "outer", cause: { message: "inner" } } } });
  });
  it("never throws into its caller (it often runs inside a catch block)", () => {
    const lines: string[] = [];
    const log = createLogger({ level: "info", domain: "t", write: (l) => lines.push(l) });
    const hostile = Object.defineProperty({}, "boom", { enumerable: true, get: () => { throw new Error("getter"); } });
    expect(() => log.info("big", { n: 10n ** 20n })).not.toThrow();
    expect(() => log.warn("getter", { hostile })).not.toThrow();
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: "big", context: { n: "100000000000000000000" } });
    expect(JSON.parse(lines[1]!)).toMatchObject({ level: "WARN", event: "getter", logSerializationError: expect.stringMatching(/getter/) });

    const broken = createLogger({ level: "info", domain: "t", write: () => { throw new Error("EPIPE"); } });
    expect(() => broken.error("sink_gone")).not.toThrow();
  });
  it("survives deeply nested input", () => {
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let i = 0; i < 1000; i++) deep = (deep["n"] = {}) as Record<string, unknown>;
    expect(() => JSON.stringify(redact(root))).not.toThrow();
  });
});

describe("nvidia-smi parsing", () => {
  it("parses the first GPU", () => {
    expect(parseNvidiaSmi("NVIDIA GeForce RTX 5090 Laptop GPU, 19800, 24463, 93\r\n")).toEqual({ name: "NVIDIA GeForce RTX 5090 Laptop GPU", usedMb: 19800, totalMb: 24463, utilizationPct: 93 });
  });
  it.each(["", "garbage", "GPU, x, y, z", "GPU, 1, 0, 5"])("returns null for %j", (s) => expect(parseNvidiaSmi(s)).toBeNull());
});

const msg = (role: "user" | "assistant", content: string, status: StoredMessage["status"] = "complete") =>
  ({ id: crypto.randomUUID(), conversationId: crypto.randomUUID(), role, content, thinking: null, provider: null, model: null, status, usage: null, error: null, createdAt: "" }) as unknown as StoredMessage;

describe("fitHistory", () => {
  it("keeps the newest messages within ~70% of the context and skips failed replies", () => {
    const history = [msg("user", "a".repeat(7000)), msg("assistant", "b".repeat(7000)), msg("assistant", "x", "error"), msg("user", "latest")];
    const fitted = fitHistory(history, 4096);
    expect(fitted[0]?.role).toBe("system");
    expect(fitted.at(-1)).toEqual({ role: "user", content: "latest" });
    expect(fitted.some((m) => m.content === "x")).toBe(false);
    expect(fitted.some((m) => m.content.startsWith("a"))).toBe(false);
  });
  it("skips empty assistant replies so they don't waste the budget", () => {
    const fitted = fitHistory([msg("user", "q"), msg("assistant", "   "), msg("user", "again")], 4096);
    expect(fitted.map((m) => m.content)).toEqual([expect.any(String), "q", "again"]);
  });
  it("always keeps the latest message even if it alone exceeds the budget", () => {
    const fitted = fitHistory([msg("user", "z".repeat(100_000))], 2048);
    expect(fitted).toHaveLength(2);
  });
});

describe("titleFrom", () => {
  it.each([
    ["Refactor the parser\nmore", "Refactor the parser"],
    ["   ", "New conversation"],
    ["x".repeat(80), `${"x".repeat(57)}…`],
  ])("%j -> %j", (input, expected) => expect(titleFrom(input)).toBe(expected));
});

describe("conversation titles", () => {
  it("never cuts an emoji in half at the truncation point", () => {
    const title = titleFrom(`${"a".repeat(56)}😀 and then a lot more text after it`);
    expect(title.endsWith("😀…")).toBe(true);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(title)).toBe(false);
  });
});
