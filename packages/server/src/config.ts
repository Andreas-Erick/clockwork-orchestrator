import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { parseTelemetryEnv, type TelemetryConfig } from "./telemetry.ts";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1"]);

const EnvSchema = z.object({
  CO_HOST: z.string().trim().default("127.0.0.1"),
  CO_PORT: z.coerce.number().int().min(0).max(65535).default(4317),
  CO_TOKEN: z.string().trim().optional().transform((v) => (v ? v : undefined)),
  CO_ALLOWED_ORIGINS: z
    .string()
    .optional()
    .transform((v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean)),
  CO_DATA_DIR: z.string().trim().optional().transform((v) => (v ? v : undefined)),
  CO_WEB_DIR: z.string().trim().optional().transform((v) => (v ? v : undefined)),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  CO_LOOPBACK_AUTH: z.enum(["token", "off"]).default("token"),
});

export interface ServerConfig {
  readonly host: string;
  readonly port: number;
  readonly token: string | undefined;
  readonly allowedOrigins: readonly string[];
  readonly dataDir: string;
  readonly webDir: string | undefined;
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly isLoopback: boolean;
  /** "token": the CLI server makes and keeps its own token even on loopback. "off": Host/Origin/Fetch-Metadata checks only. */
  readonly loopbackAuth: "token" | "off";
  /** OTLP trace export (CO_OTLP_ENDPOINT); null = off, the default. */
  readonly telemetry: TelemetryConfig | null;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/** Fail-fast typed environment validation. */
export function loadConfig(env: Readonly<Record<string, string | undefined>>, cwd: string): ServerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`);
    throw new ConfigError(`Invalid configuration:\n${lines.join("\n")}\nSee .env.example for the accepted values.`);
  }
  const e = parsed.data;
  const isLoopback = LOOPBACK.has(e.CO_HOST);
  if (!isLoopback && !e.CO_TOKEN) {
    throw new ConfigError(
      `CO_HOST=${e.CO_HOST} exposes the server beyond this machine, so CO_TOKEN is required.\n` +
        `Set CO_TOKEN to a long random value (for example: node -e "console.log(crypto.randomBytes(24).toString('base64url'))").`,
    );
  }
  if (e.CO_TOKEN && e.CO_TOKEN.length < 16) throw new ConfigError("CO_TOKEN must be at least 16 characters.");
  const telemetry = parseTelemetryEnv(env);
  if (!telemetry.ok) throw new ConfigError(telemetry.message);
  return {
    host: e.CO_HOST,
    port: e.CO_PORT,
    token: e.CO_TOKEN,
    allowedOrigins: e.CO_ALLOWED_ORIGINS,
    dataDir: path.resolve(cwd, e.CO_DATA_DIR ?? "data"),
    webDir: e.CO_WEB_DIR ? path.resolve(cwd, e.CO_WEB_DIR) : undefined,
    logLevel: e.LOG_LEVEL,
    isLoopback,
    loopbackAuth: e.CO_LOOPBACK_AUTH,
    telemetry: telemetry.config,
  };
}

const LOCAL_TOKEN_FILE = "local-token";

/**
 * The token a loopback CLI server uses when CO_TOKEN isn't set. With it, a no-header local client (another
 * user's process, an old browser without Fetch Metadata) can't drive the API. It is kept in the data folder so the
 * 30-day session cookie survives restarts. Delete the file to rotate it.
 */
export async function ensureLocalToken(dataDir: string): Promise<string> {
  const file = path.join(dataDir, LOCAL_TOKEN_FILE);
  const existing = (await readFile(file, "utf8").catch(() => "")).trim();
  if (existing.length >= 32) return existing;
  await mkdir(dataDir, { recursive: true });
  const token = randomBytes(24).toString("base64url");
  await writeFile(file, `${token}\n`, { mode: 0o600 });
  return token;
}
