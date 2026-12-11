import type { DatabaseSync } from "node:sqlite";
import {
  ProfileOverride,
  applyProfile,
  profileTag,
  resolveProfile,
  schemaForDialect,
  type ChatRequest,
  type ModelProvider,
  type MovementProfile,
  type ProfileMode,
  type ProviderId,
} from "@co/core";

/**
 * Movement Profiles at one seam: every provider is wrapped so each chat request gets its model family's
 * sampling and system-prompt conventions (plus any accepted per-model override), whichever service sent it.
 */
export interface ProfileRegistry {
  resolve(model: string, family?: string): { profile: MovementProfile; override: ProfileOverride | null };
  tag(model: string, mode: ProfileMode, family?: string): string;
  getOverride(model: string): ProfileOverride | null;
  listOverrides(): ProfileOverride[];
  /** Saves an override, bumping its revision. Returns the stored value. */
  saveOverride(input: Omit<ProfileOverride, "revision" | "updatedAt">): ProfileOverride;
  removeOverride(model: string): boolean;
}

export function createProfileRegistry(db: DatabaseSync, now: () => Date = () => new Date()): ProfileRegistry {
  const stmt = {
    get: db.prepare("SELECT override_json FROM profile_overrides WHERE model = ?"),
    list: db.prepare("SELECT override_json FROM profile_overrides ORDER BY model"),
    upsert: db.prepare(
      "INSERT INTO profile_overrides (model, override_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(model) DO UPDATE SET override_json = excluded.override_json, updated_at = excluded.updated_at",
    ),
    remove: db.prepare("DELETE FROM profile_overrides WHERE model = ?"),
  };

  function parse(raw: unknown): ProfileOverride | null {
    if (typeof raw !== "string") return null;
    try {
      const parsed = ProfileOverride.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  const getOverride = (model: string): ProfileOverride | null => parse((stmt.get.get(model) as { override_json?: unknown } | undefined)?.override_json);

  return {
    resolve(model, family) {
      return { profile: resolveProfile(model, family), override: getOverride(model) };
    },
    tag(model, mode, family) {
      return profileTag(resolveProfile(model, family), mode, getOverride(model));
    },
    getOverride,
    listOverrides() {
      return (stmt.list.all() as { override_json: unknown }[]).map((r) => parse(r.override_json)).filter((o): o is ProfileOverride => o !== null);
    },
    saveOverride(input) {
      const previous = getOverride(input.model);
      const next = ProfileOverride.parse({ ...input, revision: (previous?.revision ?? 0) + 1, updatedAt: now().toISOString() });
      stmt.upsert.run(next.model, JSON.stringify(next), next.updatedAt);
      return next;
    },
    removeOverride(model) {
      return Number(stmt.remove.run(model).changes) > 0;
    },
  };
}

/**
 * Wraps a provider so its chat requests pass through the model's Movement Profile, and so structured-output
 * schemas are compiled for the backend's grammar dialect (flattened for llama.cpp's GBNF converter).
 */
export function profiledProvider(provider: ModelProvider, profiles: ProfileRegistry, familyOf: (model: string) => string | undefined): ModelProvider {
  return {
    ...provider,
    chat(request: ChatRequest, signal: AbortSignal) {
      const { profile, override } = profiles.resolve(request.model, familyOf(request.model));
      const caps = provider.capabilities(request.model);
      const profiled = applyProfile(request, profile, caps, override);
      return provider.chat(profiled.format ? { ...profiled, format: schemaForDialect(caps.grammarDialect, profiled.format) } : profiled, signal);
    },
  };
}

export function profileProviders(
  providers: ReadonlyMap<ProviderId, ModelProvider>,
  profiles: ProfileRegistry,
  familyOf: (provider: ProviderId, model: string) => string | undefined,
): ReadonlyMap<ProviderId, ModelProvider> {
  return new Map([...providers].map(([id, p]) => [id, profiledProvider(p, profiles, (m) => familyOf(id, m))] as const));
}
