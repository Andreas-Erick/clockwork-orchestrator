import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertWorkspaceRootAllowed, isInsideAppData, isSecretFile, protectAppDataDir, resolveInside } from "../src/path-guard.ts";
import { fsSearch } from "../src/tools.ts";
import { lineDiff } from "../src/diff.ts";

const base = realpathSync.native(mkdtempSync(path.join(tmpdir(), "co-guard-")));
const root = path.join(base, "ws");
const outside = path.join(base, "outside");
mkdirSync(path.join(root, "src"), { recursive: true });
mkdirSync(outside);
writeFileSync(path.join(root, "src", "a.ts"), "x");
let linkMade = false;
try {
  symlinkSync(outside, path.join(root, "escape"), "junction");
  linkMade = true;
} catch {
  // junctions may be unavailable; that case is skipped below
}
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("resolveInside", () => {
  it("resolves normal relative paths, including files that don't exist yet", async () => {
    expect(await resolveInside(root, "src/a.ts")).toBe(path.join(root, "src", "a.ts"));
    expect(await resolveInside(root, "new/dir/file.txt")).toBe(path.join(root, "new", "dir", "file.txt"));
    expect(await resolveInside(root, ".")).toBe(root);
  });

  it.each([
    "../outside/x.txt",
    "src/../../outside",
    "\\\\server\\share\\x",
    "//server/share/x",
    "\\\\?\\C:\\x",
    "src/a.ts:secret",
    "CON",
    "src/nul.txt",
    "CONIN$",
    "conout$.log",
    "COM¹",
    "lpt³.txt",
    "bad\0name",
    "",
  ])("rejects %j", async (p) => {
    await expect(resolveInside(root, p)).rejects.toMatchObject({ code: "forbidden" });
  });

  it.runIf(process.platform === "win32").each(["..\\outside\\x.txt", "C:\\Windows\\System32\\drivers\\etc\\hosts"])("rejects Windows-style escape %j", async (p) => {
    await expect(resolveInside(root, p)).rejects.toMatchObject({ code: "forbidden" });
  });

  it.runIf(linkMade)("rejects paths that escape through a junction", async () => {
    await expect(resolveInside(root, "escape/secret.txt")).rejects.toThrow(/outside the workspace/);
  });
});

describe("isSecretFile ([SEC-06])", () => {
  it.each([".env", ".env.local", "config/.env.production", "id_rsa", "id_ed25519", "certs/server.pem", "tls.key", "store.pfx", ".npmrc", ".git-credentials", ".ssh/known_hosts", "home/.aws/credentials", ".git/config",
    ".netrc", "_netrc", ".pypirc", "vault.kdbx", "putty.ppk", "cert.p12", "app.jks", "release.keystore", "id_ecdsa", "id_dsa",
    ".kube/config", ".docker/config.json", ".gnupg/pubring.kbx", ".azure/msal_token_cache.json"])(
    "flags %s",
    (p) => expect(isSecretFile(p)).toBe(true),
  );
  it.each([".env.example", ".env.sample", "src/env.ts", "keyboard.ts", "docs/keys.md", "src/config.ts", "config", "id_rsa_notes.md", ".env.template", ".env.defaults", ".env.default"])("allows %s", (p) =>
    expect(isSecretFile(p)).toBe(false),
  );
});

describe("assertWorkspaceRootAllowed ([SEC-06])", () => {
  const env = {
    WINDIR: "C:\\Windows",
    ProgramFiles: "C:\\Program Files",
    ProgramData: "C:\\ProgramData",
    APPDATA: "C:\\Users\\me\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
  };
  const home = "C:\\Users\\me";
  it.runIf(process.platform === "win32").each([
    "C:\\",
    "D:\\",
    "C:\\Users\\me",
    "C:\\Windows\\System32",
    "C:\\Program Files\\App",
    "C:\\Users\\me\\AppData\\Roaming\\Code",
    "C:\\Users\\me\\AppData\\Local\\Google\\Chrome",
  ])("refuses %s", (p) => expect(() => assertWorkspaceRootAllowed(p, env, home)).toThrow(/can't be a workspace/));
  // Some systems only define SystemRoot (not WINDIR); 32-bit programs live under ProgramFiles(x86).
  it.runIf(process.platform === "win32").each(["C:\\Windows\\Temp", "C:\\Program Files (x86)\\Steam"])("refuses %s via SystemRoot / ProgramFiles(x86)", (p) => {
    const { WINDIR: _omit, ...rest } = env;
    const alt = { ...rest, SystemRoot: "C:\\Windows", "ProgramFiles(x86)": "C:\\Program Files (x86)" };
    expect(() => assertWorkspaceRootAllowed(p, alt, home)).toThrow(/can't be a workspace/);
  });
  it.runIf(process.platform === "win32").each(["C:\\Users\\me\\dev\\app", "C:\\Users\\me\\AppData\\Local\\Temp\\co-x", "D:\\work\\repo"])(
    "allows %s",
    (p) => expect(() => assertWorkspaceRootAllowed(p, env, home)).not.toThrow(),
  );
});

describe("lineDiff", () => {
  it("marks added and removed lines with context", () => {
    const d = lineDiff("a\nb\nc", "a\nB\nc\nd");
    expect(d.added).toBe(2);
    expect(d.removed).toBe(1);
    expect(d.diff).toBe("  a\n- b\n+ B\n  c\n+ d");
  });
  it("elides unchanged runs longer than the 3-line context", () => {
    const before = Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n");
    const after = before.replace("l0", "L0").replace("l11", "L11");
    const d = lineDiff(before, after);
    expect(d).toMatchObject({ added: 2, removed: 2 });
    expect(d.diff.split("\n")).toEqual(["- l0", "+ L0", "  l1", "  l2", "  l3", "…", "  l8", "  l9", "  l10", "- l11", "+ L11"]);
  });
  it("shows only the changed line of a huge file (shared prefix/suffix skip the quadratic LCS)", () => {
    const big = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join("\n");
    // No timer: without the prefix/suffix skip the 50k × 50k LCS table (~10 GB) can't even be allocated, and the
    // output shape below pins the fast path deterministically.
    const d = lineDiff(big, big.replace("line 25000\n", "LINE 25000\n"));
    expect(d).toMatchObject({ added: 1, removed: 1 });
    expect(d.diff.split("\n")).toHaveLength(8); // 3 context + -/+ + 3 context
  });
  it("treats a new file as all additions", () => {
    expect(lineDiff("", "x\ny")).toMatchObject({ added: 2, removed: 0 });
  });
});

describe("Clockwork's own data folder inside a workspace", () => {
  it("is out of reach of model paths and of fs_search, while the rest of the workspace works", async () => {
    const repo = path.join(base, "clockwork-repo");
    mkdirSync(path.join(repo, "data"), { recursive: true });
    mkdirSync(path.join(repo, "src"), { recursive: true });
    writeFileSync(path.join(repo, "data", "clockwork.db"), "needle-in-email-text");
    writeFileSync(path.join(repo, "src", "app.ts"), "needle-in-source");
    protectAppDataDir(path.join(repo, "data"));

    expect(isInsideAppData(path.join(repo, "DATA", "x"))).toBe(process.platform === "win32");
    await expect(resolveInside(repo, "data/clockwork.db")).rejects.toThrow(/Clockwork's own data folder/);
    await expect(resolveInside(repo, "data")).rejects.toThrow(/Clockwork's own data folder/);
    await expect(resolveInside(repo, "src/app.ts")).resolves.toBe(path.join(repo, "src", "app.ts"));

    const out = await fsSearch.run({ query: "needle", path: "." }, { rootReal: repo, readOnly: true, signal: new AbortController().signal });
    expect(out).toContain("src/app.ts:1");
    expect(out).not.toContain("clockwork.db");
  });
});

describe("one-click notes folder", () => {
  it("makes the Clockwork notes folder once and reuses it", async () => {
    const { bootApp, postJson, getJson } = await import("./harness.ts");
    const { app, dataDir } = await bootApp();
    const first = await postJson(app, "/api/workspaces/notes-folder");
    expect(first.status).toBe(201);
    const { workspace } = (await first.json()) as { workspace: { name: string; path: string; readOnly: boolean; sensitive: boolean } };
    expect(workspace).toMatchObject({ name: "Clockwork notes", readOnly: false, sensitive: false });
    expect(workspace.path.toLowerCase()).toBe(realpathSync.native(path.join(dataDir, "Clockwork notes")).toLowerCase());
    const again = await postJson(app, "/api/workspaces/notes-folder");
    expect(again.status).toBe(200);
    expect((await getJson<{ workspaces: unknown[] }>(app, "/api/workspaces")).workspaces).toHaveLength(1);
  });
});
