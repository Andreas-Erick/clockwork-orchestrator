import { describe, expect, it } from "vitest";
import { exposureWarning, findLaunchers, launch, launchEnv, parseNetstat, type LaunchSpec } from "../src/engine-host.ts";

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
