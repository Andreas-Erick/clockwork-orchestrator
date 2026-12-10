/** Colour palettes for the 3D floor, one per app theme, plus the agent accent-hue mapping. Pure data. */
import type { AgentDescriptor } from "./atelier-state.ts";
import type { ThemeId } from "../state/prefs.ts";

export interface ThemePalette {
  readonly bg: number;
  readonly fog: number;
  readonly floorMain: number;
  readonly floorInner: number;
  readonly ringMetal: number;
  readonly deskBody: number;
  readonly deskTop: number;
  readonly accent: number;
  readonly brass: number;
  readonly ok: number;
  readonly warn: number;
  readonly danger: number;
  readonly violet: number;
  readonly chassis: number;
  readonly screenBg: string;
  readonly screenBorder: string;
  readonly screenTitle: string;
  readonly screenText: string;
}

export const PALETTES: Record<ThemeId, ThemePalette> = {
  graphite: {
    bg: 0x0c1214,
    fog: 0x0c1214,
    floorMain: 0x141d20,
    floorInner: 0x192428,
    ringMetal: 0x35585a,
    deskBody: 0x1d272b,
    deskTop: 0x263438,
    accent: 0x60d3cd,
    brass: 0xe2b857,
    ok: 0x77cb7b,
    warn: 0xefb656,
    danger: 0xf3766f,
    violet: 0xa98ef5,
    chassis: 0xd9e4e6,
    screenBg: "#0a1113",
    screenBorder: "#3a7d7a",
    screenTitle: "#60d3cd",
    screenText: "#dce8ea",
  },
  walnut: {
    bg: 0x15110e,
    fog: 0x15110e,
    floorMain: 0x211a16,
    floorInner: 0x2a211c,
    ringMetal: 0x7a5f32,
    deskBody: 0x332720,
    deskTop: 0x45352b,
    accent: 0xe2bc64,
    brass: 0xf0c96e,
    ok: 0x6fc884,
    warn: 0xf39254,
    danger: 0xee6d69,
    violet: 0xc49df0,
    chassis: 0xefe6d8,
    screenBg: "#140f0c",
    screenBorder: "#8c6d32",
    screenTitle: "#e2bc64",
    screenText: "#f2eee7",
  },
  paper: {
    bg: 0xe9e5de,
    fog: 0xe9e5de,
    floorMain: 0xf5f2ec,
    floorInner: 0xebe6dd,
    ringMetal: 0x8fa3ba,
    deskBody: 0xd8d2c7,
    deskTop: 0xfdfbf7,
    accent: 0x21579c,
    brass: 0xb57c24,
    ok: 0x277539,
    warn: 0xc97316,
    danger: 0xba3630,
    violet: 0x6b4ec7,
    chassis: 0x323c4a,
    screenBg: "#16202e",
    screenBorder: "#2d64ad",
    screenTitle: "#7fb3ff",
    screenText: "#eef3fa",
  },
};

export const HUE_COLOR: Record<AgentDescriptor["accentHue"], keyof Pick<ThemePalette, "accent" | "brass" | "violet" | "ok" | "danger">> = {
  teal: "accent",
  brass: "brass",
  violet: "violet",
  emerald: "ok",
  coral: "danger",
};
