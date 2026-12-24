import { MAX_SKILL_FILE_CHARS, SKILL_MAX_TOKENS, skillSize, skillTokens, type Skill, type SkillFolder, type StoredMessage } from "@co/core";
import { decodeTextFile } from "./typed-text.ts";

/** What the folder picker gives for each file. */
export interface PickedFile {
  readonly webkitRelativePath: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

const TEXT = /\.(md|markdown|txt)$/i;

/**
 * Reads a chosen folder: SKILL.md and the text files it mentions. Of everything else only the name goes along, so
 * scripts and pictures never leave the folder. Null when there is no SKILL.md at its top.
 */
export async function readSkillFolder(picked: readonly PickedFile[]): Promise<SkillFolder | null> {
  const files = picked.map((file) => {
    const [folder = "", ...rest] = file.webkitRelativePath.split("/");
    return { file, folder, path: rest.join("/") };
  });
  const main = files.find((f) => f.path === "SKILL.md") ?? files.find((f) => f.path.toLowerCase() === "skill.md");
  if (!main) return null;
  const read = async (f: (typeof files)[number]) => ({ path: f.path, text: decodeTextFile(new Uint8Array(await f.file.arrayBuffer())).slice(0, MAX_SKILL_FILE_CHARS) });
  const skill = await read(main);
  const mentioned = files.filter((f) => f !== main && TEXT.test(f.path) && f.file.size <= MAX_SKILL_FILE_CHARS && skill.text.includes(f.path)).slice(0, 99);
  // One too large to ever fit a prompt is only listed.
  const linked = (await Promise.all(mentioned.map(read))).filter((f) => skillSize(skillTokens(f.text, [])) !== "too_long");
  const sent = new Set([main.path, ...linked.map((f) => f.path)]);
  return { folder: main.folder, files: [skill, ...linked], otherFiles: files.filter((f) => !sent.has(f.path)).map((f) => f.path.slice(0, 300)).slice(0, 500) };
}

/** What the user chose in each chat since the app opened, by conversation id; null is the chat that hasn't started, or no skill. */
export type SkillPicks = ReadonlyMap<string | null, string | null>;

/** A skill chosen before the first message belongs to the chat that message starts. */
export function picksForNewChat(picks: SkillPicks, conversationId: string): SkillPicks {
  const chosen = picks.get(null);
  if (chosen === undefined) return picks;
  const next = new Map(picks).set(conversationId, chosen);
  next.delete(null);
  return next;
}

/** The skill that is on in a chat: what the user last chose there, or else the one its last answer used. */
export function skillInChat(skills: readonly Skill[], picks: SkillPicks, conversationId: string | null, messages: readonly StoredMessage[]): Skill | null {
  const picked = picks.get(conversationId);
  const id = picked !== undefined ? picked : conversationId === null ? null : (messages.findLast((m) => m.role === "assistant" && m.receipt)?.receipt?.skill?.id ?? null);
  return skills.find((s) => s.id === id) ?? null;
}

export function sizeNote(tokens: number): { readonly text: string; readonly tone: "ok" | "warn" | "danger" } {
  const about = `About ${tokens.toLocaleString("en-US")} tokens`;
  const size = skillSize(tokens);
  if (size === "too_long") return { text: `${about}. At most ${SKILL_MAX_TOKENS.toLocaleString("en-US")} fit, so it needs to be shorter.`, tone: "danger" };
  if (size === "long") return { text: `${about}. That's long: small models often follow a short skill better.`, tone: "warn" };
  return { text: `${about}.`, tone: "ok" };
}
