import { spawn } from "node:child_process";
import { AppError } from "@co/core";

/**
 * Encrypts connector secrets at rest (ADR-0009, SEC-04). On Windows this is DPAPI with CurrentUser scope, the same
 * mechanism Electron's safeStorage uses, reached through PowerShell so the CLI server and the desktop app share it.
 *
 * What it protects: a copied, synced or backed-up data folder, another Windows user, and any tool that only reads
 * files. What it can't: code that runs as this same user can ask DPAPI to decrypt, as it could drive Clockwork itself.
 */
export interface SecretStore {
  /** "dpapi" seals for real; "plain" stores the text as is (platforms without a keystore). */
  readonly kind: "dpapi" | "plain";
  seal(plain: string): Promise<string>;
  open(sealed: string): Promise<string>;
}

/** Starting PowerShell takes under a second, but well over ten on a busy or slow machine. */
const TIMEOUT_MS = 30_000;

const DPAPI_SCRIPT = (op: "Protect" | "Unprotect") =>
  [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Security",
    "$in = [Console]::In.ReadToEnd().Trim()",
    `$out = [System.Security.Cryptography.ProtectedData]::${op}([Convert]::FromBase64String($in), $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    "[Console]::Out.Write([Convert]::ToBase64String($out))",
  ].join("; ");

function runDpapi(op: "Protect" | "Unprotect", inputBase64: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", DPAPI_SCRIPT(op)], {
      windowsHide: true,
      timeout: TIMEOUT_MS,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (b: Buffer) => (out += b.toString("utf8")));
    child.stderr.on("data", (b: Buffer) => (err += b.toString("utf8")));
    child.on("error", (e) => reject(new AppError("internal", `Couldn't start PowerShell to use Windows data protection: ${e.message}`, { cause: e })));
    child.on("close", (code) => {
      // The error text names only the failing call, never the data, so it is safe to surface.
      if (code === 0 && out.trim()) resolve(out.trim());
      else reject(new AppError("internal", `Windows data protection failed (${op}, exit ${code}): ${err.trim().split("\n")[0]?.slice(0, 200) ?? ""}`));
    });
    child.stdin.end(inputBase64);
  });
}

export const dpapiSecretStore: SecretStore = {
  kind: "dpapi",
  seal: async (plain) => runDpapi("Protect", Buffer.from(plain, "utf8").toString("base64")),
  open: async (sealed) => Buffer.from(await runDpapi("Unprotect", sealed), "base64").toString("utf8"),
};

export const plainSecretStore: SecretStore = {
  kind: "plain",
  seal: async (plain) => plain,
  open: async (sealed) => sealed,
};

export function defaultSecretStore(platform: NodeJS.Platform = process.platform): SecretStore {
  return platform === "win32" ? dpapiSecretStore : plainSecretStore;
}
