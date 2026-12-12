import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ExtractedDocument } from "@co/core";
import { createEnginesService } from "../src/engines.ts";
import { createLogger } from "../src/log.ts";
import { extractPdfFile, extractPdfText, formatPdfText } from "../src/pdf.ts";
import { createRagService } from "../src/rag.ts";
import { EngineScheduler } from "../src/scheduler.ts";
import { openStore } from "../src/store.ts";
import { openTaskStore } from "../src/task-store.ts";
import { fsRead, fsSearch } from "../src/tools.ts";
import { bootApp, onCleanup, tempDir } from "./harness.ts";
import { makePdf } from "./make-pdf.ts";

const PAPER = makePdf(
  [
    ["Attention Budgets in Small Models", "Abstract", "We measure (local) model recall."],
    null, // a scanned figure page: no text layer
    ["Results", "Recall improved by 42% with chunked reading.", "The zebrafish baseline was weaker."],
  ],
  { title: "Attention Budgets" },
);
const silent = createLogger({ level: "error", domain: "test", write: () => undefined });

describe("PDF text extraction", () => {
  it("reads each page, the title, and names scanned pages instead of hiding them", async () => {
    const pdf = await extractPdfText(PAPER);
    expect(pdf).toMatchObject({ numPages: 3, scannedPages: [2], title: "Attention Budgets", truncated: false });
    expect(pdf.pages[0]).toBe("Attention Budgets in Small Models\nAbstract\nWe measure (local) model recall.");
    const text = formatPdfText(pdf);
    expect(text.startsWith("[Page 2 is a scanned image with no text layer; its content isn't included.]")).toBe(true);
    expect(text).toContain("[page 1]\nAttention Budgets in Small Models");
    expect(text).toContain("[page 3]\nResults\nRecall improved by 42%");
    expect(text).not.toContain("[page 2]");
  });

  it("says plainly when a PDF is all scans", async () => {
    const pdf = await extractPdfText(makePdf([null, null]));
    expect(formatPdfText(pdf)).toBe("[This PDF is scanned: none of its 2 pages has a text layer, so no text could be read.]");
  });

  it("refuses files that aren't PDFs, survives damaged ones, and stops a parse that overruns", async () => {
    await expect(extractPdfText(Buffer.from("hello, not a pdf"))).rejects.toThrow("That file isn't a PDF.");
    await expect(extractPdfText(Buffer.from("%PDF-1.7\n\x00\x01garbage with no objects at all"))).rejects.toThrow(/Couldn't read that PDF/);
    await expect(extractPdfText(PAPER, { timeoutMs: 1 })).rejects.toThrow(/took over/);
  });
});

describe("PDFs in a workspace", () => {
  const ctxFor = (dir: string) => ({ rootReal: dir, readOnly: true, signal: new AbortController().signal });

  it("fs_read returns the text with page markers, and fs_search hits line up with fs_read line numbers", async () => {
    const dir = tempDir("co-pdf-");
    writeFileSync(path.join(dir, "paper.pdf"), PAPER);
    const full = await fsRead.run({ path: "paper.pdf" }, ctxFor(dir));
    expect(full).toContain("[page 3]\nResults");

    const hits = await fsSearch.run({ query: "zebrafish", path: "." }, ctxFor(dir));
    const line = Number(/paper\.pdf:(\d+): The zebrafish baseline was weaker\./.exec(hits)?.[1]);
    expect(line).toBeGreaterThan(0);
    expect(await fsRead.run({ path: "paper.pdf", startLine: line, endLine: line }, ctxFor(dir))).toContain(`${line}: The zebrafish baseline was weaker.`);
  });

  it("re-reads a PDF only when the file changes", async () => {
    const dir = tempDir("co-pdf-");
    const file = path.join(dir, "notes.pdf");
    writeFileSync(file, makePdf([["first version"]]));
    const first = await extractPdfFile(file);
    expect(await extractPdfFile(file)).toBe(first); // cached
    writeFileSync(file, makePdf([["second version, longer"]]));
    expect((await extractPdfFile(file)).pages[0]).toBe("second version, longer");
  });

  it("indexes each page for search, so a retrieved passage cites its page", async () => {
    const dir = tempDir("co-pdf-");
    writeFileSync(path.join(dir, "paper.pdf"), PAPER);
    const store = openStore(":memory:");
    onCleanup(() => store.close());
    const ws = openTaskStore(store.database).createWorkspace({ name: "papers", path: dir, readOnly: true });
    const scheduler = new EngineScheduler(1);
    const engines = createEnginesService({ providers: new Map(), scheduler, gpu: async () => null, pendingGates: () => 0, log: silent });
    onCleanup(() => engines.dispose());
    const rag = createRagService({ db: store.database, engines, scheduler, log: silent });

    expect(await rag.indexWorkspace(ws, new AbortController().signal)).toMatchObject({ filesIndexed: 1, chunksIndexed: 2 });
    const hit = await rag.retrieve(ws.id, "zebrafish baseline", new AbortController().signal);
    expect(hit?.citations[0]?.source).toBe("paper.pdf#page=3");
  });
});

describe("POST /api/documents/extract", () => {
  it("returns a PDF's text for a chat attachment, and refuses other content", async () => {
    const { app } = await bootApp();
    const post = (body: BodyInit, type: string) => fetch(`${app.url}/api/documents/extract`, { method: "POST", headers: { "content-type": type }, body });
    const ok = await post(new Uint8Array(PAPER), "application/pdf");
    expect(ok.status).toBe(200);
    const doc = (await ok.json()) as ExtractedDocument;
    expect(doc).toMatchObject({ numPages: 3, scannedPages: [2], truncated: false, title: "Attention Budgets" });
    expect(doc.text).toContain("[page 1]");
    expect((await post(new Uint8Array(PAPER), "application/json")).status).toBe(422);
    expect((await post("not a pdf", "application/pdf")).status).toBe(422);
  });
});
