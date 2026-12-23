import { describe, expect, it } from "vitest";
import type { Skill, StoredMessage } from "@co/core";
import { readSkillFolder, sizeNote, skillInChat, type PickedFile } from "../src/lib/skill-view.ts";

const file = (webkitRelativePath: string, text: string, onRead = () => undefined as void): PickedFile => {
  const bytes = new TextEncoder().encode(text);
  return { webkitRelativePath, size: bytes.length, arrayBuffer: async () => (onRead(), new Uint8Array(bytes).buffer) };
};

describe("reading a chosen folder", () => {
  it("takes SKILL.md and the text files it mentions, and only names the rest", async () => {
    const read: string[] = [];
    const note = (name: string) => () => void read.push(name);
    const got = await readSkillFolder([
      file("tea/scripts/go.sh", "rm", note("go.sh")),
      file("tea/SKILL.md", "See [a](./docs/a.md) and scripts/go.sh"),
      file("tea/docs/a.md", "A"),
      file("tea/docs/b.md", "B", note("b.md")),
    ]);
    expect(got).toEqual({ folder: "tea", files: [{ path: "SKILL.md", text: "See [a](./docs/a.md) and scripts/go.sh" }, { path: "docs/a.md", text: "A" }], otherFiles: ["scripts/go.sh", "docs/b.md"] });
    expect(read).toEqual([]);
  });
  it("finds nothing in a folder of skills", async () => {
    expect(await readSkillFolder([file("skills/tea/SKILL.md", "x")])).toBeNull();
    expect(await readSkillFolder([])).toBeNull();
  });
});

describe("the skill that is on in a chat", () => {
  const skill = (id: string) => ({ id, name: id }) as Skill;
  const skills = [skill("a"), skill("b")];
  const reply = (id: string | null) => ({ role: "assistant", receipt: id ? { skill: { id } } : {} }) as StoredMessage;
  const on = (...args: [Parameters<typeof skillInChat>[1], string | null, StoredMessage[]]) => skillInChat(skills, ...args)?.id ?? null;

  it("is the one its last answer used, so it survives a restart", () => {
    expect(on(null, "c1", [reply("a"), reply("b")])).toBe("b");
    expect(on(null, "c1", [reply("a"), reply(null)])).toBeNull();
    expect(on(null, null, [])).toBeNull();
  });
  it("is what the user chose in this chat, including none, and never leaks into another", () => {
    expect(on({ conversationId: "c1", skillId: null }, "c1", [reply("a")])).toBeNull();
    expect(on({ conversationId: "c1", skillId: "b" }, "c2", [])).toBeNull();
    expect(on({ conversationId: null, skillId: "b" }, null, [])).toBe("b");
  });
  it("is off once the skill is removed", () => expect(on({ conversationId: "c1", skillId: "gone" }, "c1", [])).toBeNull());
});

describe("the size note", () => {
  it("warns before it refuses", () => expect([2_500, 2_501, 5_000, 5_001].map((n) => sizeNote(n).tone)).toEqual(["ok", "warn", "warn", "danger"]));
});
