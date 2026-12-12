import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { AppError } from "@co/core";
import type { Logger } from "./log.ts";
import type { SecretStore } from "./secret-store.ts";

/** The optional Brave Search API key (ADR-0014), sealed with the OS keystore like the Gmail sign-in. */
export const BraveKeyBody = z.strictObject({ key: z.string().trim().min(10).max(200).regex(/^[\w-]+$/, "That doesn't look like an API key.") });

export interface WebSettings {
  braveKey(): string | null;
  setBraveKey(key: string): Promise<void>;
  clearBraveKey(): void;
}

const KEY = "brave_search_api_key";

export async function createWebSettings(deps: { db: DatabaseSync; secrets: SecretStore; log: Logger }): Promise<WebSettings> {
  const { db, secrets, log } = deps;
  const get = db.prepare("SELECT store, sealed FROM sealed_secrets WHERE key = ?");
  const put = db.prepare("INSERT INTO sealed_secrets (key, store, sealed) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET store = excluded.store, sealed = excluded.sealed");
  const del = db.prepare("DELETE FROM sealed_secrets WHERE key = ?");

  let brave: string | null = null;
  const row = get.get(KEY) as { store: string; sealed: string } | undefined;
  if (row) {
    try {
      if (row.store === "dpapi" && secrets.kind !== "dpapi") throw new Error("keystore_mismatch");
      brave = row.store === "dpapi" ? await secrets.open(row.sealed) : row.sealed;
    } catch (err) {
      log.warn("brave_key_unreadable", { reason: err instanceof Error ? err.name : "unknown" });
    }
  }

  return {
    braveKey: () => brave,
    async setBraveKey(key) {
      const parsed = BraveKeyBody.safeParse({ key });
      if (!parsed.success) throw new AppError("validation_failed", "That doesn't look like a Brave Search API key.");
      put.run(KEY, secrets.kind, await secrets.seal(parsed.data.key));
      brave = parsed.data.key;
    },
    clearBraveKey() {
      del.run(KEY);
      brave = null;
    },
  };
}
