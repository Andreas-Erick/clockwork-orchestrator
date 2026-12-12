import { useCallback, useState } from "react";
import { z } from "zod";
import { CognitiveEffort, ModelRef, ProviderId } from "@co/core";

export const ThemeId = z.enum(["graphite", "paper", "walnut"]);
export type ThemeId = z.infer<typeof ThemeId>;
export const THEME_LABELS: Record<ThemeId, string> = { graphite: "Graphite & Verdigris", paper: "Drafting Paper", walnut: "Walnut & Brass" };

export const LayoutMode = z.enum(["desk", "split", "atelier"]);
export type LayoutMode = z.infer<typeof LayoutMode>;

/** 3D floor frame pacing: "smooth" renders every display frame while visible; "eco" keeps the co-tenancy caps. */
export const AtelierFrameMode = z.enum(["smooth", "eco"]);
export type AtelierFrameMode = z.infer<typeof AtelierFrameMode>;

const Prefs = z.object({
  schemaVersion: z.literal(1),
  theme: ThemeId.catch("graphite"),
  layout: LayoutMode.catch("desk"),
  atelierAutoFollow: z.boolean().catch(true),
  atelierFrameMode: AtelierFrameMode.catch("smooth"),
  provider: ProviderId.nullable().catch(null),
  model: z.string().nullable().catch(null),
  think: z.boolean().catch(false),
  effort: CognitiveEffort.catch("auto"),
  groundInWorkspace: z.boolean().catch(false),
  verifyCode: z.boolean().catch(true),
  /** academic_ieee: cite only the given sources, IEEE style, checked after each reply. */
  writingMode: z.enum(["normal", "academic_ieee", "my_voice"]).catch("normal"),
  /** New tasks may search the web (every search and page read is approved). Off by default. */
  webResearch: z.boolean().catch(false),
  workspaceId: z.string().nullable().catch(null),
  /** Gear Train picks for new tasks: unset means the chat model does every step. */
  workerModel: ModelRef.nullable().catch(null),
  escalationModel: ModelRef.nullable().catch(null),
});
export type Prefs = z.infer<typeof Prefs>;

const KEY = "co.prefs";
const DEFAULTS: Prefs = {
  schemaVersion: 1,
  theme: "graphite",
  layout: "desk",
  atelierAutoFollow: true,
  atelierFrameMode: "smooth",
  provider: null,
  model: null,
  think: false,
  effort: "auto",
  groundInWorkspace: false,
  verifyCode: true,
  writingMode: "normal",
  webResearch: false,
  workspaceId: null,
  workerModel: null,
  escalationModel: null,
};

/** Versioned local preferences that fall back to defaults when missing or corrupted. */
export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const parsed = Prefs.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function usePrefs(): [Prefs, (patch: Partial<Omit<Prefs, "schemaVersion">>) => void] {
  const [prefs, setPrefs] = useState(loadPrefs);
  const update = useCallback((patch: Partial<Omit<Prefs, "schemaVersion">>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // storage full or blocked: keep the in-memory value
      }
      return next;
    });
  }, []);
  return [prefs, update];
}
