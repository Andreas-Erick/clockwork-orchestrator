import { describe, expect, it } from "vitest";
import { LLAMACPP_PRESETS, formatLlamaServerCommand } from "@co/core";
import { exposureWarning, findLaunchers, launch, launchEnv, llamaServerLaunch, parseNetstat, type LaunchSpec } from "../src/engine-host.ts";

const NETSTAT = `
Active Connections

  Proto  Local Address          Foreign Address        State           PID
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1100
  TCP    127.0.0.1:4317         0.0.0.0:0              LISTENING       2200
  TCP    [::]:11434             [::]:0                 LISTENING       3148
  TCP    192.168.1.5:50000      52.1.1.1:443           ESTABLISHED     400
`;

describe("parseNetstat", () => {
  it("keeps only listening TCP sockets, including IPv6", () => {
    expect(parseNetstat(NETSTAT)).toEqual([
      { address: "0.0.0.0", port: 135 },
      { address: "127.0.0.1", port: 4317 },
      { address: "[::]", port: 11434 },
    ]);
  });
  it("finds listeners on localized Windows too (state word translated or mangled by the OEM codepage)", () => {
    const german = [
      "  Proto  Lokale Adresse         Remoteadresse          Status           PID",
      "  TCP    0.0.0.0:11434          0.0.0.0:0              ABHÖREN          99",
      "  TCP    [::]:4317              [::]:0                 ABH\uFFFDREN         98",
      "  TCP    192.168.1.5:50000      52.1.1.1:443           HERGESTELLT      400",
    ].join("\r\n");
    expect(parseNetstat(german)).toEqual([
      { address: "0.0.0.0", port: 11434 },
      { address: "[::]", port: 4317 },
    ]);
  });
  it("tolerates empty or garbled output", () => {
    expect(parseNetstat("")).toEqual([]);
    expect(parseNetstat("TCP x LISTENING")).toEqual([]);
  });
});

describe("exposureWarning", () => {
  const signal = new AbortController().signal;
  it("warns when the engine's port is bound to all interfaces", async () => {
    const w = await exposureWarning("Ollama", "http://127.0.0.1:11434", async () => [{ address: "[::]", port: 11434 }], signal);
    expect(w?.message).toMatch(/all network interfaces \(\[::\]:11434\)/);
    expect(w?.fix).toContain("OLLAMA_HOST");
  });
  it("stays quiet for a loopback-only listener", async () => {
    expect(await exposureWarning("Ollama", "http://127.0.0.1:11434", async () => [{ address: "127.0.0.1", port: 11434 }], signal)).toBeNull();
  });
  it("doesn't probe engines configured on another host", async () => {
    let probed = false;
    await exposureWarning("vLLM", "http://10.0.0.5:8000", async () => ((probed = true), []), signal);
    expect(probed).toBe(false);
  });
});

describe("launchers", () => {
  const env = { LOCALAPPDATA: "C:\\Users\\u\\AppData\\Local", USERPROFILE: "C:\\Users\\u" };
  it("finds installed Ollama and LM Studio only", () => {
    const found = findLaunchers(env, (p) => p.endsWith("ollama app.exe") || p.endsWith("lms.exe"));
    expect(found.ollama?.exe).toMatch(/Ollama[\\/]ollama app\.exe$/);
    expect(found.lmstudio).toMatchObject({ args: ["server", "start"] });
    expect(found.llamacpp).toBeUndefined();
    expect(findLaunchers(env, () => false)).toEqual({});
  });

  it.each(["0.0.0.0", "0.0.0.0:11434", "http://0.0.0.0:11434", "::"])("never starts an engine with OLLAMA_HOST=%s", (host) => {
    expect(launchEnv({ OLLAMA_HOST: host, PATH: "x" })).toEqual({ PATH: "x" });
  });

  it("keeps a deliberate loopback OLLAMA_HOST", () => {
    expect(launchEnv({ OLLAMA_HOST: "127.0.0.1:11500" })).toEqual({ OLLAMA_HOST: "127.0.0.1:11500" });
  });

  it("launches the known executable with the cleaned env, and refuses unknown engines", () => {
    const calls: { spec: LaunchSpec; env: NodeJS.ProcessEnv }[] = [];
    launch({ exe: "ollama app.exe", args: [] }, (spec, e) => calls.push({ spec, env: e }), { OLLAMA_HOST: "0.0.0.0" });
    expect(calls).toEqual([{ spec: { exe: "ollama app.exe", args: [] }, env: {} }]);
    expect(() => launch(undefined, () => undefined, {})).toThrow(/start it yourself/);
  });
});

describe("llama.cpp launch presets (flags from tools/server/README.md)", () => {
  const base = ["-m", "C:\\models\\qwen.gguf", "--host", "127.0.0.1", "--port", "8080"];
  const exe = "C:\\llama\\llama-server.exe";
  const model = "C:\\models\\qwen.gguf";

  it("builds the exact argv for each preset", () => {
    expect(llamaServerLaunch(exe, { preset: "standard", model })).toEqual({ exe, args: base });
    expect(llamaServerLaunch(exe, { preset: "fastEdits", model }).args).toEqual([...base, "--spec-type", "ngram-mod"]);
    expect(llamaServerLaunch(exe, { preset: "reranker", model }).args).toEqual([...base, "--reranking", "--ubatch-size", "2048"]);
    expect(llamaServerLaunch(exe, { preset: "parallel", model }).args).toEqual([...base, "-np", "4", "--kv-unified"]);
    expect(llamaServerLaunch(exe, { preset: "parallel", model, parallel: 3 }).args).toEqual([...base, "-np", "3", "--kv-unified"]);
    expect(llamaServerLaunch(exe, { preset: "parallel", model, parallel: 99 }).args).toContain("16");
  });

  it("adds no speculative, rerank or slot flag to the default preset, and never a removed --draft flag", () => {
    const args = llamaServerLaunch(exe, { preset: "standard", model }).args;
    expect(args.filter((a) => a.startsWith("--spec") || a.startsWith("--draft") || a === "--reranking" || a === "-np" || a === "--slot-save-path")).toEqual([]);
    for (const p of LLAMACPP_PRESETS) {
      expect(llamaServerLaunch(exe, { preset: p.id, model }).args.some((a) => a.startsWith("--draft"))).toBe(false);
      // Loopback only, whatever the preset: the engine has no password.
      expect(llamaServerLaunch(exe, { preset: p.id, model }).args.slice(2, 4)).toEqual(["--host", "127.0.0.1"]);
    }
  });

  it("appends the slot save path for prompt-cache save/restore with any preset, and honours the port", () => {
    expect(llamaServerLaunch(exe, { preset: "fastEdits", model, port: 9931, slotSavePath: "C:\\co\\slots" }).args).toEqual([
      "-m", model, "--host", "127.0.0.1", "--port", "9931", "--spec-type", "ngram-mod", "--slot-save-path", "C:\\co\\slots",
    ]);
  });

  it("is startable only when the exe and model are configured, using the chosen preset", () => {
    const env = { CO_LLAMACPP_EXE: exe, CO_LLAMACPP_MODEL: model, CO_LLAMACPP_PRESET: "reranker", CO_LLAMACPP_URL: "http://127.0.0.1:8090" };
    expect(findLaunchers(env, (p) => p === exe).llamacpp).toEqual({ exe, args: ["-m", model, "--host", "127.0.0.1", "--port", "8090", "--reranking", "--ubatch-size", "2048"] });
    expect(findLaunchers({ ...env, CO_LLAMACPP_PRESET: "bogus", CO_LLAMACPP_URL: "not a url" }, () => true).llamacpp?.args).toEqual(base);
    expect(findLaunchers({ CO_LLAMACPP_EXE: exe }, () => true).llamacpp).toBeUndefined();
    expect(findLaunchers(env, () => false).llamacpp).toBeUndefined();
  });

  it("formats a copyable command that quotes paths with spaces", () => {
    expect(formatLlamaServerCommand("C:\\Program Files\\llama-server.exe", ["-m", "D:\\my models\\a.gguf", "--port", "8080"])).toBe(
      '"C:\\Program Files\\llama-server.exe" -m "D:\\my models\\a.gguf" --port 8080',
    );
  });
});
