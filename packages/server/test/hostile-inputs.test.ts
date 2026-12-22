import { readFileSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { messageText } from "../src/gmail.ts";
import { htmlToText, tagBlocks } from "../src/markup.ts";
import { buildContextualChunks, createRagService } from "../src/rag.ts";
import { createEnginesService } from "../src/engines.ts";
import { createLogger } from "../src/log.ts";
import { EngineScheduler } from "../src/scheduler.ts";
import { openStore } from "../src/store.ts";
import { openTaskStore } from "../src/task-store.ts";
import { fsEdit } from "../src/tools.ts";
import { decodePage, pageText } from "../src/web-search.ts";
import { bootApp, onCleanup, tempDir } from "./harness.ts";

const latin1 = (s: string) => Buffer.from(s, "latin1");

describe("folder files with very long lines", () => {
  const minutes = Array.from({ length: 220 }, (_, i) => `Paragraph ${i}. ${"The committee discussed the budget at length. ".repeat(18)}`).join("\n");
  const oneLine = `{"items":[${Array.from({ length: 6_000 }, (_, i) => `{"id":${i},"name":"budget line ${i}"}`).join(",")}]}`;

  it("are cut into parts that fit a prompt, without losing text or line numbers", () => {
    for (const text of [minutes, oneLine]) {
      const chunks = buildContextualChunks("notes.md", text);
      expect(Math.max(...chunks.map((c) => c.content.length))).toBeLessThanOrEqual(4_000);
      expect(chunks.at(-1)!.endLine).toBe(text.split("\n").length);
    }
    expect(buildContextualChunks("x.json", oneLine).map((c) => c.content).join("")).toContain('"id":5999');
    const at = buildContextualChunks("notes.md", minutes).find((c) => c.content.includes("Paragraph 100."))!;
    expect(at.startLine <= 101 && at.endLine >= 101).toBe(true);
  });

  it("keeps chunks of ordinary files at 55 lines with 10 repeated", () => {
    const chunks = buildContextualChunks("a.ts", Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join("\n"));
    expect(chunks.map((c) => [c.startLine, c.endLine])).toEqual([[1, 55], [46, 100], [91, 120]]);
  });

  it("stay within the room given, also in a folder prepared before parts were limited", async () => {
    const dir = tempDir("co-long-");
    writeFileSync(path.join(dir, "minutes.md"), minutes);
    const log = createLogger({ level: "error", domain: "t", write: () => undefined });
    const store = openStore(":memory:");
    const scheduler = new EngineScheduler(1);
    const engines = createEnginesService({ providers: new Map(), scheduler, gpu: async () => null, pendingGates: () => 0, log });
    onCleanup(() => (engines.dispose(), store.close()));
    const ws = openTaskStore(store.database).createWorkspace({ name: "w", path: dir, readOnly: true });
    const rag = createRagService({ db: store.database, engines, scheduler, log });
    const signal = new AbortController().signal;
    await rag.indexWorkspace(ws, signal);
    expect((await rag.retrieve(ws.id, "committee budget", signal, { maxChars: 9_000 }))!.contextBlock.length).toBeLessThan(11_000);

    // One huge part, as an older version stored it; the words asked for are deep inside.
    const deep = `${minutes}\nThe zebra enclosure costs 4 million.\n${minutes}`;
    store.database.prepare("UPDATE rag_chunks SET content = ?, start_line = 1, end_line = 441").run(deep);
    const old = (await rag.retrieve(ws.id, "committee budget zebra enclosure", signal))!;
    expect(old.contextBlock.length).toBeLessThan(40_000);
    expect(old.passages[0]!.content).toContain("zebra enclosure");
    expect(old.citations[0]!.startLine).toBeGreaterThan(200);
    expect(old.citations[0]!.endLine).toBeLessThan(240);
  });
});

describe("text that isn't UTF-8", () => {
  it("a page is read in the encoding it names", () => {
    expect(decodePage(latin1("Müller fand für Zürich 5 °C."), "text/html; charset=ISO-8859-1")).toBe("Müller fand für Zürich 5 °C.");
    expect(decodePage(latin1('<meta charset="windows-1252"><p>Tromsø åpner</p>'), "text/html")).toContain("Tromsø åpner");
    expect(decodePage(latin1('<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"><p>Zoë</p>'), "text/html")).toContain("Zoë");
    expect(decodePage(Buffer.from("Tromsø"), "text/html")).toBe("Tromsø");
    expect(decodePage(Buffer.from("Tromsø"), "text/html; charset=made-up")).toBe("Tromsø");
  });

  it("a file is not edited, because writing it back would damage it", async () => {
    const dir = tempDir("co-enc-");
    const before = latin1("Kjære Åse,\nvi ses mandag.\nJørgen £ 5\n");
    writeFileSync(path.join(dir, "brev.txt"), before);
    const ctx = { rootReal: dir, readOnly: false, signal: new AbortController().signal };
    await expect(fsEdit.run(fsEdit.input.parse({ path: "brev.txt", target: "mandag", replacement: "tirsdag" }), ctx)).rejects.toThrow(/isn't saved as UTF-8/);
    expect(readFileSync(path.join(dir, "brev.txt"))).toEqual(before);
  });
});

describe("web pages and emails with odd markup", () => {
  it("reads a page that is one big form, and still drops a small one", () => {
    const article = `<p>${"Emissions fell 12% in 2025. ".repeat(12)}</p>`;
    expect(pageText(`<body><a href="#c">Skip to content</a><form id="aspnetForm">${article}</form></body>`)).toContain("Emissions fell 12%");
    expect(pageText("<body><p>Plain page.</p><form><label>Your email</label></form></body>")).toBe("Plain page.");
    expect(pageText(`<body>${article}<form><label>Your email</label></form></body>`)).not.toContain("Your email");
  });

  it("isn't thrown off by letters that grow when lower-cased", () => {
    expect(tagBlocks("<title>İİİİ</title><MAIN>Hello world</MAIN>", "main")).toEqual(["Hello world"]);
    expect(htmlToText("<p>İİİİİİ İstanbul</p><style>.sec{color:red}</style><p>Toplantı saat 10:00.</p>")).toMatch(/^İİİİİİ İstanbul\s+Toplantı saat 10:00\.$/);
  });

  it("reads the HTML of an email whose plain-text part is blank", () => {
    const data = (s: string) => ({ data: Buffer.from(s).toString("base64url") });
    const payload = { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: data("\r\n \r\n") }, { mimeType: "text/html", body: data("<p>Your invoice of 420 EUR is due.</p>") }] };
    expect(messageText(payload)).toBe("Your invoice of 420 EUR is due.");
  });
});

describe("odd addresses", () => {
  it.each(["//", "///", "//elsewhere/api/conversations", "/%"])("%s gets an answer", async (target) => {
    const { app } = await bootApp();
    const status = await new Promise((resolve, reject) => {
      get({ host: "127.0.0.1", port: new URL(app.url).port, path: target, timeout: 3_000 }, (res) => (res.resume(), resolve(res.statusCode)))
        .on("timeout", () => reject(new Error("no answer")))
        .on("error", reject);
    });
    expect(status).toBeGreaterThanOrEqual(400);
  });
});
