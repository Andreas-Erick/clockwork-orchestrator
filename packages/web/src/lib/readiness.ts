/**
 * The one line above the composer that speaks only when the chosen mode is missing something it needs, with the
 * button that fixes it. It disappears once everything is in place (onboarding audit, UX-UPGRADE-02).
 */
export type ReadinessAction = "attach" | "use-folder" | "notes-folder";

export interface ComposerState {
  readonly mode: "chat" | "delegate";
  readonly writingMode: string;
  readonly hasAttachment: boolean;
  readonly groundInFolder: boolean;
  readonly folders: number;
  readonly webResearch: boolean;
  /** A document is being read right now (the reading bar already shows it, and a second pick must wait). */
  readonly reading?: boolean;
  /** What the user has typed so far; a task about email gets email wording. */
  readonly draft: string;
}

export interface Readiness {
  readonly message: string;
  readonly actions: readonly ReadinessAction[];
}

const MENTIONS_EMAIL = /\b(e-?mails?|inbox|gmail|mail|replies|reply)\b/i;

export function readiness(s: ComposerState): Readiness | null {
  if (s.reading) return null;
  if (s.mode === "chat" && s.writingMode === "academic_ieee" && !s.hasAttachment && !(s.groundInFolder && s.folders > 0)) {
    return { message: "Academic style cites only sources you give it.", actions: s.folders > 0 ? ["attach", "use-folder"] : ["attach"] };
  }
  if (s.mode === "delegate" && s.folders === 0) {
    const about = s.webResearch ? "Research tasks" : MENTIONS_EMAIL.test(s.draft) ? "Email tasks" : "Tasks";
    return { message: `${about} keep their notes and results in a folder.`, actions: ["notes-folder"] };
  }
  return null;
}

export const READINESS_LABELS: Readonly<Record<ReadinessAction, string>> = {
  attach: "Attach a PDF",
  "use-folder": "Use my folder",
  "notes-folder": "Use a Clockwork notes folder",
};
