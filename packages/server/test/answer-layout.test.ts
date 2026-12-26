import { describe, expect, it } from "vitest";
import { tidyChatFormatting } from "../src/answer-layout.ts";
import { bootApp, fakeOllama, ndjson, postJson, readSse } from "./harness.ts";

describe("tidyChatFormatting", () => {
  it("removes decoration and leaves words, structure and code alone", () => {
    const reply = "### ✅ Plan\n\n---\n\n1. **a** b\n2. **c** d\n- ✅ **e**\n- **f** **g** **h** 🌟\n\n```\n**x** ✅\n```\nGood luck! 🌟";
    expect(tidyChatFormatting(reply, "plan it")).toBe("### Plan\n\n1. a b\n2. c d\n- e\n- f g h\n\n```\n**x** ✅\n```\nGood luck!");
  });

  it("keeps a little bold, emoji the user likes, and a table's ruling", () => {
    expect(tidyChatFormatting("Take **two** pills.", "")).toBe("Take **two** pills.");
    expect(tidyChatFormatting("Done 🎉", "thanks 🙂")).toBe("Done 🎉");
    expect(tidyChatFormatting("| a | b |\n| --- | --- |\n| 1 | 2 |", "")).toBe("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(tidyChatFormatting("Title\n---\nText", "")).toBe("Title\n---\nText");
  });
});

describe("what looks like decoration but isn't", () => {
  it("keeps signs like ™ and ©, and a reply that is only an emoji", () => {
    expect(tidyChatFormatting("© 2026 Acme\nMade by Acme™", "")).toBe("© 2026 Acme\nMade by Acme™");
    expect(tidyChatFormatting("👍", "")).toBe("👍");
    expect(tidyChatFormatting("⚠️ Back up first.", "")).toBe("Back up first.");
  });
});

describe("the layout of chat answers", () => {
  it("asks for plain paragraphs in ordinary chat, unless the user wants a list", async () => {
    const systems: string[] = [];
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          systems.push((JSON.parse(raw) as { messages: { content: string }[] }).messages[0]!.content);
          res.end(ndjson([{ message: { content: "✅ Paris." } }, { done: true }]));
        },
      }),
    });
    const send = async (content: string) => {
      const { conversation } = (await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } };
      const events = await readSse<{ type: string; message?: { content: string } }>(await postJson(app, `/api/conversations/${conversation.id}/messages`, { content, provider: "ollama", model: "m", effort: "instant" }));
      return events.find((e) => e.type === "done")!.message!.content;
    };
    expect(await send("What's the capital of France?")).toBe("Paris.");
    expect(systems[0]).toContain("in plain paragraphs");
    expect(await send("Give me a list of capitals")).toBe("✅ Paris.");
    expect(systems[1]).not.toContain("in plain paragraphs");
  });
});
