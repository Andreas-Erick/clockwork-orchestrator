import { z } from "zod";

/**
 * Skills (ADR-0032): instructions the user imports from a SKILL.md folder or writes in the app, and switches on for a
 * chat. They are text only. The app never runs a skill's scripts, and a skill never gives the model more permissions.
 */
export const SKILL_WARN_TOKENS = 2_500;
/** The Agent Skills specification advises at most 5,000 tokens for the instructions. */
export const SKILL_MAX_TOKENS = 5_000;
export const MAX_SKILL_FILE_CHARS = 200_000;
const CHARS_PER_TOKEN = 3.5;

const Name = z.string().trim().min(1, "Give the skill a name").max(64);
const Description = z.string().trim().min(1, "Say what the skill is for").max(1_024);
const Body = z.string().trim().min(1, "Write the instructions").max(MAX_SKILL_FILE_CHARS);

/** A relative path inside the skill's own folder, with forward slashes. */
const SkillPath = z
  .string()
  .min(1)
  .max(300)
  .refine((p) => !/[\\:\0]/.test(p) && p.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "Not a path inside the skill's folder");

export const SkillFile = z.strictObject({ path: SkillPath, text: z.string().max(MAX_SKILL_FILE_CHARS) });
export type SkillFile = z.infer<typeof SkillFile>;

export const Skill = z.strictObject({
  id: z.string().uuid(),
  name: Name,
  /** What it is for, shown where a skill is chosen. Not part of the prompt. */
  description: Description,
  body: z.string(),
  /** Linked text files the user chose to include. */
  files: z.array(SkillFile),
  source: z.enum(["written", "imported"]),
  license: z.string().nullable(),
  /** Changes whenever the text the model gets changes. */
  version: z.string(),
  tokens: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Skill = z.infer<typeof Skill>;

export const SkillsReply = z.strictObject({ skills: z.array(Skill) });

export const WriteSkillBody = z.strictObject({ name: Name, description: Description, body: Body });
export type WriteSkillBody = z.infer<typeof WriteSkillBody>;

/** A folder as the browser read it: the text files, and only the names of everything else. */
export const SkillFolder = z.strictObject({
  folder: z.string().trim().min(1).max(200),
  files: z.array(SkillFile).min(1).max(100),
  otherFiles: z.array(z.string().max(300)).max(500).default([]),
});
export type SkillFolder = z.infer<typeof SkillFolder>;

export const ImportSkillBody = z.strictObject({
  source: SkillFolder,
  /** Linked files to include. */
  include: z.array(SkillPath).max(100).default([]),
  /** The skill this one replaces, once the user has seen what changed. */
  replaces: z.string().uuid().optional(),
});
export type ImportSkillBody = z.input<typeof ImportSkillBody>;

export const SkillPreview = z.strictObject({
  name: z.string(),
  description: z.string(),
  license: z.string().nullable(),
  /** The skill's own list of tools it expects. Shown, never acted on. */
  allowedTools: z.string().nullable(),
  body: z.string(),
  links: z.array(z.strictObject({ path: z.string(), text: z.string(), included: z.boolean() })),
  warnings: z.array(z.string()),
  /** Lines that ask for something chat can't do. A hint, not a verdict. */
  unsupported: z.array(z.string()),
  /** An imported skill with the same name, and what this version changes in it. */
  replaces: z.strictObject({ id: z.string().uuid(), diff: z.string(), added: z.number().int(), removed: z.number().int() }).nullable(),
});
export type SkillPreview = z.infer<typeof SkillPreview>;

/** The text the model gets: the instructions, then each included file under its name. */
export function skillText(body: string, files: readonly SkillFile[]): string {
  return [body.trim(), ...files.map((f) => `# File: ${f.path}\n\n${f.text.trim()}`)].join("\n\n");
}

/** Scripts from Hindi and Thai to Chinese and Japanese take about one token per character. */
const DENSE_FROM = 0x0900;

export function skillTokens(body: string, files: readonly SkillFile[]): number {
  const text = skillText(body, files);
  let dense = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) >= DENSE_FROM) dense++;
  return Math.ceil(dense + (text.length - dense) / CHARS_PER_TOKEN);
}

export type SkillSize = "ok" | "long" | "too_long";
export function skillSize(tokens: number): SkillSize {
  return tokens > SKILL_MAX_TOKENS ? "too_long" : tokens > SKILL_WARN_TOKENS ? "long" : "ok";
}
