/**
 * The one line above the composer that speaks only when the chosen mode is missing something it needs, with the
 * button that fixes it. It disappears once everything is in place (onboarding audit, UX-UPGRADE-02).
 */
export type ReadinessAction = "attach" | "use-folder" | "notes-folder" | "use-larger-model" | "prepare-folder";

export interface ComposerState {
  readonly mode: "chat" | "delegate";
  readonly writingMode: string;
  readonly hasAttachment: boolean;
  readonly groundInFolder: boolean;
  readonly folders: number;
  /** The chosen folder, when chat may search it. Unprepared folders answer nothing, so the line says so first. */
  readonly folder?: { readonly name: string; readonly search: FolderSearch } | null;
  readonly webResearch: boolean;
  /** A document is being read right now (the reading bar already shows it, and a second pick must wait). */
  readonly reading?: boolean;
  /** A larger installed model, when a document is attached while a small model is selected. */
  readonly largerModel?: string | null;
  /** What the user has typed so far; a task about email gets email wording. */
  readonly draft: string;
}

export interface Readiness {
  readonly message: string;
  readonly actions: readonly ReadinessAction[];
}

/** Whether chat and research can look things up in a folder. */
export type FolderSearch = "ready" | "unprepared" | "preparing" | "sensitive";

export function folderSearch(w: { readonly id: string; readonly sensitive: boolean; readonly indexedChunks?: number | undefined }, preparingId: string | null): FolderSearch {
  if (w.sensitive) return "sensitive";
  if (preparingId === w.id) return "preparing";
  return w.indexedChunks ? "ready" : "unprepared";
}

const MENTIONS_EMAIL = /\b(e-?mails?|inbox|gmail|mail|replies|reply)\b/i;

export function readiness(s: ComposerState): Readiness | null {
  if (s.reading) return null;
  if (s.mode === "chat" && s.groundInFolder && s.folder && s.folder.search !== "ready") {
    if (s.folder.search === "sensitive") return { message: `${s.folder.name} is marked sensitive, so chat can't search it. Answers won't use its files.`, actions: [] };
    if (s.folder.search === "preparing") return { message: `Preparing ${s.folder.name} for search. Answers use its files once that's done.`, actions: [] };
    return { message: `${s.folder.name} isn't ready to search yet, so answers won't use its files.`, actions: ["prepare-folder"] };
  }
  if (s.mode === "chat" && s.writingMode === "academic_ieee" && !s.hasAttachment && !(s.groundInFolder && s.folders > 0)) {
    return { message: "Academic style cites only sources you give it.", actions: s.folders > 0 ? ["attach", "use-folder"] : ["attach"] };
  }
  if (s.mode === "delegate" && s.folders === 0) {
    const about = s.webResearch ? "Research tasks" : MENTIONS_EMAIL.test(s.draft) ? "Email tasks" : "Tasks";
    return { message: `${about} keep their notes and results in a folder.`, actions: ["notes-folder"] };
  }
  if (s.mode === "chat" && s.hasAttachment && s.largerModel) {
    return { message: `Small models mix up figures in documents more often. ${s.largerModel} reads them more reliably, but slower.`, actions: ["use-larger-model"] };
  }
  return null;
}

export const READINESS_LABELS: Readonly<Record<ReadinessAction, string>> = {
  attach: "Attach a PDF",
  "use-folder": "Use my folder",
  "notes-folder": "Use a Clockwork notes folder",
  "use-larger-model": "Use the larger model",
  "prepare-folder": "Prepare it now",
};
