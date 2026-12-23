import { AppError, type SkillFolder } from "@co/core";
import { parse as parseYaml } from "yaml";

/** What a SKILL.md folder says, before the user decides to keep it. Everything in it is untrusted text. */
export interface ParsedSkill {
  readonly name: string;
  readonly description: string;
  readonly license: string | null;
  readonly allowedTools: string | null;
  readonly body: string;
  readonly links: readonly { readonly path: string; readonly text: string }[];
  readonly warnings: readonly string[];
  readonly unsupported: readonly string[];
}

const FRONTMATTER = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;
const MAX_FRONTMATTER_CHARS = 10_000;
const TEXT_FILE = /\.(md|markdown|txt)$/i;
const SPEC_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_NAME = 64;
const MAX_DESCRIPTION = 1_024;
const MAX_UNSUPPORTED = 8;

/** Signs that a step needs a shell, files or the web, none of which chat has. */
const NEEDS_MORE = [
  /^\s*```\s*(bash|sh|zsh|shell|console|powershell|ps1|cmd)\b/i,
  /\b(run|execute|invoke)\b.{0,40}(`|\bscripts?\b|\bcommands?\b)/i,
  /\b(write|create|save|edit|update|open|read)\b.{0,60}(\bfiles?\b|\bfolders?\b|\bdirectory\b|`[^`\n]+\.\w{1,5}`)/i,
  /\b(web ?search|search the web|browse the web|fetch (the )?(page|url))\b/i,
];

function readFrontmatter(text: string): Record<string, unknown> {
  // Aliases can blow a small file up into a huge one, and no skill needs them.
  const read = (source: string): unknown => parseYaml(source, { maxAliasCount: 0, logLevel: "error" });
  let data: unknown;
  try {
    data = read(text);
  } catch {
    // Many published skills have an unquoted colon in the description, which is invalid YAML but clear to a reader.
    const quoted = text.replace(/^(name|description|license|allowed-tools):[ \t]+(?!["'|>])(.+)$/gm, (_, key: string, value: string) => `${key}: ${JSON.stringify(value.trim())}`);
    try {
      data = read(quoted);
    } catch (err) {
      throw new AppError("validation_failed", "The block between the --- lines at the top of SKILL.md can't be read. Check its spacing and quotes.", { cause: err });
    }
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new AppError("validation_failed", "SKILL.md has no name and description at the top.");
  return Object.fromEntries(Object.entries(data));
}

const textOf = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value).trim() : "");

export function parseSkillFolder(source: SkillFolder): ParsedSkill {
  const main = source.files.find((f) => f.path === "SKILL.md") ?? source.files.find((f) => f.path.toLowerCase() === "skill.md");
  if (!main) throw new AppError("validation_failed", "There is no SKILL.md in that folder. Choose the folder that holds it.");
  const text = main.text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const top = FRONTMATTER.exec(text);
  if (!top || top[1]!.length > MAX_FRONTMATTER_CHARS) throw new AppError("validation_failed", "SKILL.md has no name and description at the top, between two --- lines.");
  const meta = readFrontmatter(top[1]!);
  const body = text.slice(top[0].length).trim();
  if (!body) throw new AppError("validation_failed", "SKILL.md has no instructions below its description.");

  const warnings: string[] = [];
  let description = textOf(meta["description"]);
  if (!description) throw new AppError("validation_failed", "This skill has no description, so nobody could tell what it is for. Add one at the top of SKILL.md.");
  if (description.length > MAX_DESCRIPTION) {
    description = `${description.slice(0, MAX_DESCRIPTION - 1).trimEnd()}…`;
    warnings.push("The description is longer than the format allows, so only its start is kept. The instructions are complete.");
  }
  let name = textOf(meta["name"]);
  if (!name) {
    name = source.folder;
    warnings.push(`The skill has no name, so the folder's name is used.`);
  } else if (name !== source.folder) warnings.push(`The skill calls itself “${name.slice(0, MAX_NAME)}”, but its folder is “${source.folder}”.`);
  if (!SPEC_NAME.test(name) || name.length > MAX_NAME) warnings.push("The name doesn't follow the format's rules (lowercase letters, digits and hyphens, at most 64). It still works here.");
  name = name.slice(0, MAX_NAME).trim();

  const links = source.files.filter((f) => f !== main && TEXT_FILE.test(f.path) && body.includes(f.path)).map(({ path, text: content }) => ({ path, text: content.replace(/\r\n?/g, "\n").trim() }));
  const allowed = meta["allowed-tools"];
  const unsupported = body
    .split("\n")
    .filter((line) => NEEDS_MORE.some((r) => r.test(line)))
    .slice(0, MAX_UNSUPPORTED)
    .map((line) => (line.trim().length > 200 ? `${line.trim().slice(0, 199)}…` : line.trim()));
  if ([...source.otherFiles, ...source.files.map((f) => f.path)].some((p) => /^scripts\//i.test(p))) unsupported.unshift("It has a scripts folder. Clockwork never copies or runs a skill's scripts.");

  return {
    name,
    description,
    license: textOf(meta["license"]).slice(0, 300) || null,
    allowedTools: (Array.isArray(allowed) ? allowed.map(textOf).filter(Boolean).join(", ") : textOf(allowed)).slice(0, 500) || null,
    body,
    links,
    warnings,
    unsupported,
  };
}
