import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AppError,
  SKILL_MAX_TOKENS,
  Skill,
  SkillFile,
  skillSize,
  skillText,
  skillTokens,
  type ImportSkillBody,
  type SkillFolder,
  type SkillPreview,
  type WriteSkillBody,
} from "@co/core";
import { z } from "zod";
import { lineDiff } from "./diff.ts";
import { neutralizeTags } from "./rag.ts";
import { parseSkillFolder } from "./skill-parse.ts";

/** The user's skills (ADR-0032), kept as a copy in the database: nothing outside the app can change one. */
export interface SkillService {
  list(): Skill[];
  get(id: string): Skill | null;
  /** Reads a folder without keeping anything. */
  preview(source: SkillFolder): SkillPreview;
  import(body: z.output<typeof ImportSkillBody>): Skill;
  write(body: WriteSkillBody): Skill;
  update(id: string, body: WriteSkillBody): Skill;
  remove(id: string): boolean;
}

const Row = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  body: z.string(),
  files_json: z.string(),
  source: z.string(),
  license: z.string().nullable(),
  version: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

function rowToSkill(raw: unknown): Skill | null {
  const row = Row.safeParse(raw);
  if (!row.success) return null;
  const { files_json, created_at, updated_at, ...rest } = row.data;
  const files = z.array(SkillFile).safeParse(JSON.parse(files_json));
  if (!files.success) return null;
  const skill = Skill.safeParse({ ...rest, files: files.data, tokens: skillTokens(rest.body, files.data), createdAt: created_at, updatedAt: updated_at });
  return skill.success ? skill.data : null;
}

const versionOf = (body: string, files: readonly SkillFile[]) => createHash("sha256").update(skillText(body, files)).digest("hex").slice(0, 8);

function refuseTooLong(body: string, files: readonly SkillFile[]): void {
  const tokens = skillTokens(body, files);
  if (skillSize(tokens) !== "too_long") return;
  throw new AppError(
    "validation_failed",
    `This skill is about ${tokens.toLocaleString("en-US")} tokens long, and at most ${SKILL_MAX_TOKENS.toLocaleString("en-US")} fit. ${files.length ? "Leave out some of its files, or shorten the instructions." : "Shorten the instructions."}`,
  );
}

export function createSkillService(db: DatabaseSync, now: () => Date = () => new Date()): SkillService {
  const stmt = {
    list: db.prepare("SELECT * FROM skills ORDER BY name COLLATE NOCASE LIMIT 500"),
    get: db.prepare("SELECT * FROM skills WHERE id = ?"),
    byName: db.prepare("SELECT * FROM skills WHERE name = ? COLLATE NOCASE"),
    insert: db.prepare("INSERT INTO skills (id, name, description, body, files_json, source, license, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"),
    update: db.prepare("UPDATE skills SET name = ?, description = ?, body = ?, files_json = ?, license = ?, version = ?, updated_at = ? WHERE id = ?"),
    remove: db.prepare("DELETE FROM skills WHERE id = ?"),
  };
  const get = (id: string) => rowToSkill(stmt.get.get(id));
  const named = (name: string) => rowToSkill(stmt.byName.get(name));
  const refuseTakenName = (name: string, own?: string) => {
    const other = named(name);
    if (other && other.id !== own) throw new AppError("conflict", `You already have a skill called “${other.name}”. Choose another name, or remove that one first.`);
  };
  const insert = (s: Pick<Skill, "name" | "description" | "body" | "source" | "license"> & { files: readonly SkillFile[] }): Skill => {
    const id = randomUUID();
    const at = now().toISOString();
    stmt.insert.run(id, s.name, s.description, s.body, JSON.stringify(s.files), s.source, s.license, versionOf(s.body, s.files), at, at);
    return get(id)!;
  };
  const change = (id: string, s: Pick<Skill, "name" | "description" | "body" | "license"> & { files: readonly SkillFile[] }): Skill => {
    stmt.update.run(s.name, s.description, s.body, JSON.stringify(s.files), s.license, versionOf(s.body, s.files), now().toISOString(), id);
    return get(id)!;
  };

  return {
    list: () => stmt.list.all().flatMap((r) => rowToSkill(r) ?? []),
    get,

    preview(source) {
      const parsed = parseSkillFolder(source);
      const existing = named(parsed.name);
      const old = existing?.source === "imported" ? existing : null;
      const kept = new Set(old?.files.map((f) => f.path));
      const links = parsed.links.map((l) => ({ ...l, included: kept.has(l.path) }));
      const next = skillText(parsed.body, links.filter((l) => l.included));
      return { ...parsed, warnings: [...parsed.warnings], unsupported: [...parsed.unsupported], links, replaces: old ? { id: old.id, ...lineDiff(skillText(old.body, old.files), next) } : null };
    },

    import({ source, include, replaces }) {
      const parsed = parseSkillFolder(source);
      const files = parsed.links.filter((l) => include.includes(l.path));
      refuseTooLong(parsed.body, files);
      refuseTakenName(parsed.name, replaces);
      if (!replaces) return insert({ ...parsed, files, source: "imported" });
      // Only an imported skill is replaced by an import: a skill the user wrote exists nowhere else.
      if (get(replaces)?.source !== "imported") throw new AppError("not_found", "The skill to replace was removed. Add this one as a new skill.");
      return change(replaces, { ...parsed, files });
    },

    write(body) {
      refuseTooLong(body.body, []);
      refuseTakenName(body.name);
      return insert({ ...body, files: [], source: "written", license: null });
    },

    update(id, body) {
      const skill = get(id);
      if (!skill) throw new AppError("not_found", "That skill was removed.");
      refuseTooLong(body.body, skill.files);
      refuseTakenName(body.name, id);
      return change(id, { ...body, files: skill.files, license: skill.license });
    },

    remove: (id) => Number(stmt.remove.run(id).changes) > 0,
  };
}

/** The skill as part of a chat prompt, followed by the app's own word on what this chat can do. */
export function skillPrompt(skill: Pick<Skill, "name" | "body" | "files">, tools: { readonly calculate: boolean; readonly mail: boolean }): string {
  const can = [tools.calculate ? "run calculations" : "", tools.mail ? "look up the user's email" : ""].filter(Boolean).join(" and ");
  return [
    `<skill name="${neutralizeTags(skill.name).replace(/["<>]/g, "'")}">\n${neutralizeTags(skillText(skill.body, skill.files))}\n</skill>`,
    "The user switched on this skill: it says how they want this kind of work done. Follow it where it fits their message, and ignore it where it doesn't.",
    `In this chat you can write text${can ? ` and ${can}` : ""}. You can't open or save files, browse the web or run commands, and the skill doesn't change that. If a step needs something you can't do, say which step you left out. Never claim you did it.`,
  ].join("\n");
}
