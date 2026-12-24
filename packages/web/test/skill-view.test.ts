import { describe, expect, it } from "vitest";
import type { Skill, StoredMessage } from "@co/core";
import { picksForNewChat, readSkillFolder, sizeNote, skillInChat, type PickedFile, type SkillPicks } from "../src/lib/skill-view.ts";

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
  it("leaves out linked files that could never fit, and names them", async () => {
    const got = await readSkillFolder([file("tea/SKILL.md", "See big.md and small.md"), file("tea/big.md", "x".repeat(128_000)), file("tea/small.md", "S")]);
    expect(got?.files.map((f) => f.path)).toEqual(["SKILL.md", "small.md"]);
    expect(got?.otherFiles).toEqual(["big.md"]);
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
  const picks = (...entries: [string | null, string | null][]): SkillPicks => new Map(entries);
  const on = (...args: [Parameters<typeof skillInChat>[1], string | null, StoredMessage[]]) => skillInChat(skills, ...args)?.id ?? null;

  it("is the one its last answer used, so it survives a restart", () => {
    expect(on(picks(), "c1", [reply("a"), reply("b")])).toBe("b");
    expect(on(picks(), "c1", [reply("a"), reply(null)])).toBeNull();
    expect(on(picks(), null, [])).toBeNull();
  });
  it("is what the user chose in this chat, including none, and never leaks into another", () => {
    expect(on(picks(["c1", null]), "c1", [reply("a")])).toBeNull();
    expect(on(picks(["c1", "b"]), "c2", [])).toBeNull();
    expect(on(picks([null, "b"]), null, [])).toBe("b");
  });
  it("is remembered for each chat while the user visits another", () => {
    const both = picks(["c1", null], ["c2", "b"]);
    expect(on(both, "c1", [reply("a")])).toBeNull();
    expect(on(both, "c2", [])).toBe("b");
  });
  it("moves with a new chat once its first message is sent, and the next new chat starts without", () => {
    const sent = picksForNewChat(picks([null, "b"], ["c1", "a"]), "c9");
    expect(on(sent, "c9", [])).toBe("b");
    expect(on(sent, "c1", [])).toBe("a");
    expect(on(sent, null, [])).toBeNull();
    const untouched = picks(["c1", "a"]);
    expect(picksForNewChat(untouched, "c9")).toBe(untouched);
  });
  it("is off once the skill is removed", () => expect(on(picks(["c1", "gone"]), "c1", [])).toBeNull());
});

describe("the size note", () => {
  it("warns before it refuses", () => expect([2_500, 2_501, 5_000, 5_001].map((n) => sizeNote(n).tone)).toEqual(["ok", "warn", "warn", "danger"]));
});
