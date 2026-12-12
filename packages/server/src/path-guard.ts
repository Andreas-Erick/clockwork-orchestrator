import { realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AppError } from "@co/core";

// Includes CONIN$/CONOUT$ and the superscript-digit COM/LPT aliases that Windows also treats as devices ([SEC-11]).
const WINDOWS_DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

/** Credential-bearing files that the model never reads or searches, even inside a workspace ([SEC-06]). */
const SECRET_FILE =
  /^(\.env(\.(?!example$|sample$|template$|defaults?$)[\w.-]+)?|\.npmrc|\.pypirc|\.netrc|_netrc|\.git-credentials|gmail-oauth\.json(\.tmp-\d+)?|local-token|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk))$/i;
const SECRET_DIR = /^(\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker)$/i;

/**
 * Clockwork's own data folders (the database with tool outputs and email text, sealed sign-ins, the local token).
 * The default one is <cwd>/data, which sits inside the repo, so a workspace on the Clockwork repo itself would
 * otherwise put it in the model's reach. Registered once at startup; every model path check consults it.
 */
const appDataDirs = new Set<string>();
const normCase = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);

export function protectAppDataDir(dir: string): void {
  let real = path.resolve(dir);
  try {
    real = realpathSync.native(real);
  } catch {
    // not created yet: the resolved path is what it will be
  }
  appDataDirs.add(normCase(real.replace(/[\\/]+$/, "")));
}

/** True for an absolute, already-resolved path inside a registered Clockwork data folder. */
export function isInsideAppData(absPath: string): boolean {
  const target = normCase(path.resolve(absPath));
  for (const dir of appDataDirs) {
    const rel = path.relative(dir, target);
    if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) return true;
  }
  return false;
}

export function isSecretFile(filePath: string): boolean {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  const base = parts.at(-1) ?? "";
  if (SECRET_FILE.test(base)) return true;
  if (parts.slice(0, -1).some((p) => SECRET_DIR.test(p))) return true;
  return base.toLowerCase() === "config" && parts.at(-2)?.toLowerCase() === ".git";
}

/**
 * A workspace gives the model read access to everything under it. Refuse roots whose blast radius is the whole
 * machine or the user's private data ([SEC-06]): drive roots, the home folder itself, Windows, Program Files,
 * ProgramData, and the app-data folders (browser profiles, tokens). The Temp folder stays allowed.
 */
export function assertWorkspaceRootAllowed(real: string, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): void {
  const norm = (p: string) => path.resolve(p).replace(/[\\/]+$/, "").toLowerCase();
  const target = norm(real);
  const deny = (why: string): never => {
    throw new AppError("validation_failed", `${real} can't be a workspace: ${why} Pick a project folder instead.`);
  };
  if (norm(path.parse(path.resolve(real)).root) === target) deny("it's a whole drive.");
  if (home && target === norm(home)) deny("it's your whole user folder.");
  const inside = (parent: string | undefined) => {
    if (!parent) return false;
    const rel = path.relative(norm(parent), target);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  for (const key of ["WINDIR", "SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA"]) {
    if (inside(env[key])) deny(`it's inside ${env[key]}.`);
  }
  const local = env["LOCALAPPDATA"];
  if (local && inside(local) && !inside(path.join(local, "Temp"))) deny(`it's inside ${local}.`);
}

/**
 * Resolves a model-supplied path inside a workspace root (research 4.5):
 * rejects absolute escapes, `..` traversal, UNC/device paths, NTFS streams, and
 * junctions/symlinks that resolve outside the root (checked with realpath).
 */
export async function resolveInside(rootReal: string, requested: string): Promise<string> {
  const raw = requested.trim();
  if (raw === "" || raw.includes("\0")) throw new AppError("forbidden", "Empty or invalid path.");
  if (/^(\\\\|\/\/)/.test(raw)) throw new AppError("forbidden", "Network and device paths are not allowed.");
  const withoutDrive = raw.replace(/^[a-zA-Z]:/, "");
  if (withoutDrive.includes(":")) throw new AppError("forbidden", "Alternate data streams are not allowed.");
  const candidate = path.resolve(rootReal, raw);
  for (const part of path.relative(rootReal, candidate).split(path.sep)) {
    if (WINDOWS_DEVICE.test(part)) throw new AppError("forbidden", `"${part}" is a reserved device name.`);
  }
  const within = (p: string) => {
    const rel = path.relative(rootReal, p);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  if (!within(candidate)) throw new AppError("forbidden", `${requested} is outside the workspace.`);

  // Resolve the deepest existing ancestor so links can't point outside the root.
  let existing = candidate;
  const tail: string[] = [];
  while (true) {
    const info = await stat(existing).catch(() => null);
    if (info) break;
    const parent = path.dirname(existing);
    if (parent === existing) break;
    tail.unshift(path.basename(existing));
    existing = parent;
  }
  const real = path.join(await realpath(existing), ...tail);
  if (!within(real)) throw new AppError("forbidden", `${requested} resolves outside the workspace (through a link).`);
  if (isInsideAppData(real)) throw new AppError("forbidden", `${requested} is inside Clockwork's own data folder, which stays out of the model's reach.`);
  return real;
}
