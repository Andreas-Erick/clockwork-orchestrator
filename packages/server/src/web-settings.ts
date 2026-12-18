import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { AppError } from "@co/core";
import type { Logger } from "./log.ts";
import type { SecretStore } from "./secret-store.ts";

/** Optional search API keys (ADR-0014), sealed with the OS keystore like the Gmail sign-in. */
export const ApiKeyBody = z.strictObject({ key: z.string().trim().min(10).max(200).regex(/^[\w-]+$/, "That doesn't look like an API key.") });

const SECRET_NAMES = { brave: "brave_search_api_key", openalex: "openalex_api_key" } as const;
export type SearchKeyName = keyof typeof SECRET_NAMES;
const KEY_LABELS: Readonly<Record<SearchKeyName, string>> = { brave: "Brave Search API", openalex: "OpenAlex API" };
export const isSearchKeyName = (name: string | undefined): name is SearchKeyName => name !== undefined && Object.hasOwn(SECRET_NAMES, name);

export interface WebSettings {
  key(name: SearchKeyName): string | null;
  setKey(name: SearchKeyName, key: string): Promise<void>;
  clearKey(name: SearchKeyName): void;
}

export async function createWebSettings(deps: { db: DatabaseSync; secrets: SecretStore; log: Logger }): Promise<WebSettings> {
  const { db, secrets, log } = deps;
  const get = db.prepare("SELECT store, sealed FROM sealed_secrets WHERE key = ?");
  const put = db.prepare("INSERT INTO sealed_secrets (key, store, sealed) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET store = excluded.store, sealed = excluded.sealed");
  const del = db.prepare("DELETE FROM sealed_secrets WHERE key = ?");

  const keys = new Map<SearchKeyName, string>();
  for (const name of Object.keys(SECRET_NAMES).filter(isSearchKeyName)) {
    const row = get.get(SECRET_NAMES[name]) as { store: string; sealed: string } | undefined;
    if (!row) continue;
    try {
      if (row.store === "dpapi" && secrets.kind !== "dpapi") throw new Error("keystore_mismatch");
      keys.set(name, row.store === "dpapi" ? await secrets.open(row.sealed) : row.sealed);
    } catch (err) {
      log.warn("search_key_unreadable", { service: name, reason: err instanceof Error ? err.name : "unknown" });
    }
  }

  return {
    key: (name) => keys.get(name) ?? null,
    async setKey(name, key) {
      const parsed = ApiKeyBody.safeParse({ key });
      if (!parsed.success) throw new AppError("validation_failed", `That doesn't look like a ${KEY_LABELS[name]} key.`);
      put.run(SECRET_NAMES[name], secrets.kind, await secrets.seal(parsed.data.key));
      keys.set(name, parsed.data.key);
    },
    clearKey(name) {
      del.run(SECRET_NAMES[name]);
      keys.delete(name);
    },
  };
}
