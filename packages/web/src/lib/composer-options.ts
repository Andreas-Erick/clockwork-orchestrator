import type { CognitiveEffort } from "@co/core";

/**
 * The message box shows only text, Attach, Options and Send. What the user switched on under Options stays visible as a
 * tag, and when the wording asks for something chat can't do, one line offers the right place for it.
 */
export type ActiveOption = "task" | "web-research" | "thinking" | "folder" | "academic" | "skill";

export interface OptionState {
  readonly mode: "chat" | "delegate";
  readonly effort: CognitiveEffort;
  readonly groundInFolder: boolean;
  readonly folderName: string | null;
  readonly writingMode: string;
  readonly webResearch: boolean;
  /** The skill switched on in this chat. */
  readonly skillName: string | null;
}

const THINKING: Readonly<Record<Exclude<CognitiveEffort, "auto">, string>> = { instant: "Instant answers", balanced: "Balanced thinking", deep: "Deep thinking" };

/** Everything that differs from a plain chat message, in the order it is shown. */
export function activeOptions(s: OptionState): readonly { readonly id: ActiveOption; readonly label: string }[] {
  if (s.mode === "delegate") {
    return [{ id: "task" as const, label: s.folderName ? `Task in ${s.folderName}` : "Task" }, ...(s.webResearch ? [{ id: "web-research" as const, label: "Web research" }] : [])];
  }
  return [
    ...(s.effort !== "auto" ? [{ id: "thinking" as const, label: THINKING[s.effort] }] : []),
    ...(s.groundInFolder && s.folderName ? [{ id: "folder" as const, label: `Using ${s.folderName}` }] : []),
    ...(s.writingMode === "academic_ieee" ? [{ id: "academic" as const, label: "Academic, citations [1]" }] : []),
    ...(s.skillName ? [{ id: "skill" as const, label: `Skill: ${s.skillName}` }] : []),
  ];
}

export type SuggestionKind = "schedule" | "task" | "connect-gmail" | "research" | "edit" | "academic" | "folder";

export interface Suggestion {
  readonly kind: SuggestionKind;
  readonly message: string;
  readonly action: string;
}

export interface SuggestState {
  readonly mode: "chat" | "delegate";
  readonly draft: string;
  readonly hasAttachment: boolean;
  readonly folders: number;
  readonly groundInFolder: boolean;
  readonly writingMode: string;
  readonly gmailConnected: boolean;
}

/** Only the start of the first line is read: pasted text below it is material, not the request. */
const REQUEST_CHARS = 300;
const ASKS_ABOUT = /^(how|what|why|when|who|which|where|is|are|was|were|does|do|did|should|could i|can i)\b/i;
const REPEATS = /\b(every|each)\s+(morning|evening|night|weekday|week|(mon|tues|wednes|thurs|fri|satur|sun)day|day\s+at)\b/i;
const WORK = /\b(sort|label|archive|triage|go through|check|summari[sz]e|draft|tidy|clean up|look for|find|write|prepare|collect)\b/i;
const MAIL_WORK = /\b(sort|label|archive|triage|go through|tidy|clean up|draft (short )?replies)\b/i;
const OWN_MAIL = /\b(inbox|(my|all|unread|new|today'?s)\b.{0,20}\b(e-?mails?|mail))\b/i;
const FILE_WORK = [
  /\b(rename|organi[sz]e|tidy|sort|clean up|move|convert)\b.{0,40}\b(files|folders?|documents|downloads)\b/i,
  /\b(save|put|write|create|add|update|change|edit|fix)\b.{0,60}\b(in|into|to|across) (my|this|the) (folder|project|files|repo|codebase)\b/i,
];
const RESEARCH = [/\b(research|literature) (report|review)\b/i, /\bfind (me )?(\w+ ){0,3}(papers|studies|sources)\b/i, /^(please )?(research|investigate|look into)\b/i];
const EDITS = [/\b(proofread|copy-?edit)\b/i, /\b(correct|fix|improve|polish)\b (my|this|the) ((\w+) )?(grammar|spelling|wording|text|essay|paragraph|e-?mail|writing|draft|letter)\b/i];
const CITES = /\b(ieee|with (numbered )?(citations|references)|cit(e|ing) (my|the|these|attached))\b/i;
const OWN_FILES = /\bmy (\w+ )?(files|folder|notes|documents|pdfs|papers)\b/i;

/** What the message seems to ask for, when plain chat isn't the right place. Null when it is, or when it isn't clear. */
export function suggestion(s: SuggestState): Suggestion | null {
  if (s.mode === "delegate") return null;
  const request = (s.draft.trim().split("\n", 1)[0] ?? "").slice(0, REQUEST_CHARS);
  const asks = ASKS_ABOUT.test(request);
  if (!asks && !s.hasAttachment) {
    const mail = MAIL_WORK.test(request) && OWN_MAIL.test(request);
    if (mail && !s.gmailConnected) return { kind: "connect-gmail", message: "Clockwork can work on your email once Gmail is connected.", action: "Connect Gmail" };
    if (REPEATS.test(request) && WORK.test(request)) return { kind: "schedule", message: "This sounds like something to repeat. Clockwork can start it on its own.", action: "Set a time" };
    if (mail || FILE_WORK.some((r) => r.test(request))) return { kind: "task", message: "This looks like a task. Clockwork plans the steps and asks before it changes anything.", action: "Do it as a task" };
    if (RESEARCH.some((r) => r.test(request))) return { kind: "research", message: "Clockwork can write a report with sources. You approve each web search.", action: "Make a report" };
    if (EDITS.some((r) => r.test(request))) return { kind: "edit", message: "Edit text shows each change next to the original, for you to accept or reject.", action: "Open Edit text" };
  }
  if (s.writingMode === "normal" && !asks && CITES.test(request)) return { kind: "academic", message: "Clockwork can cite only your own sources, and check each citation.", action: "Use academic style" };
  if (s.folders > 0 && !s.groundInFolder && !s.hasAttachment && OWN_FILES.test(request)) return { kind: "folder", message: "Chat can't see your files unless you let it.", action: "Use my folder" };
  return null;
}

/** The text to edit in "Proofread this: …": what follows the instruction, or nothing when only the instruction was typed. */
export function textToEdit(draft: string): string {
  const text = draft.trim();
  const newline = text.indexOf("\n");
  if (newline >= 0) return text.slice(newline).trim();
  const colon = text.indexOf(":");
  return colon >= 0 ? text.slice(colon + 1).trim() : "";
}
