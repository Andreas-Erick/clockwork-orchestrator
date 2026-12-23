import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DocumentOcrEvent, ExtractedDocument, ProviderStatus } from "@co/core";
import type { App } from "../src/app.ts";
import { cleanTranscription, ocrPrompt, pickVisionModel } from "../src/ocr.ts";
import { extractPdfText, markUnmatchedNumbers } from "../src/pdf.ts";
import { fsRead } from "../src/tools.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, postJson, readSse, tempDir } from "./harness.ts";
import { makePdf } from "./make-pdf.ts";

const PNG_BASE64_PREFIX = "iVBORw0KGgo"; // the PNG signature, base64-encoded
const MIXED = makePdf([["Introduction", "Printed text on page one."], null]); // page 2 is a scan

const status = (models: { id: string; capabilities?: string[]; sizeBytes?: number; isEmbeddingOnly?: boolean }[], reachable = true): ProviderStatus =>
  ({ id: "ollama", label: "Ollama", baseUrl: "http://x", reachable, models, canPull: true, canStart: false }) as ProviderStatus;

describe("vision model choice", () => {
  it("uses the engine's vision flag, falls back to the name, prefers the smallest, skips embedders and offline engines", () => {
    expect(pickVisionModel([status([{ id: "qwen3:8b", capabilities: ["completion"] }])])).toBeNull();
    expect(
      pickVisionModel([
        status([
          { id: "qwen3.8:27b", capabilities: ["completion", "vision"], sizeBytes: 17e9 },
          { id: "qwen3-vl:8b", capabilities: ["completion", "vision"], sizeBytes: 6e9 },
        ]),
      ]),
    ).toEqual({ provider: "ollama", model: "qwen3-vl:8b" });
    expect(pickVisionModel([status([{ id: "llava:7b" }])])?.model).toBe("llava:7b"); // no capability list: name hint
    expect(pickVisionModel([status([{ id: "devstral:24b" }, { id: "nomic-embed-vl", isEmbeddingOnly: true }])])).toBeNull();
    expect(pickVisionModel([status([{ id: "qwen3-vl:8b", capabilities: ["vision"] }], false)])).toBeNull();
  });

  it("cleans what models wrap a transcription in", () => {
    expect(cleanTranscription("```markdown\n# Title\nBody\n```")).toBe("# Title\nBody");
    expect(cleanTranscription("  [no text] ")).toBe("");
    expect(cleanTranscription("Plain text")).toBe("Plain text");
  });
});

/** A fake Ollama with one vision model: records each OCR call and answers with a transcription. */
function visionOllama(calls: { prompt: string; image: string }[]) {
  return fakeOllama({
    models: [{ name: "qwen3-vl:8b", size: 6e9 }],
    chat: (_req, raw, res) => {
      const body = JSON.parse(raw) as { messages: { content: string; images?: string[] }[] };
      const msg = body.messages.at(-1)!;
      calls.push({ prompt: msg.content, image: msg.images?.[0] ?? "" });
      res.writeHead(200);
      res.end(ndjson([{ message: { content: "```\nFigure 2: 42 cats\n```" } }, { done: true, eval_count: 9 }]));
    },
  });
}

async function postPdf(url: string, pathname: string, bytes: Buffer): Promise<Response> {
  return fetch(`${url}${pathname}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: new Uint8Array(bytes) });
}

/** Waits for the engine scan itself: reading a PDF in each try can outlast the poll on a busy computer. */
const engineScanned = (app: App) => expect.poll(() => app.engines.lastScan().some((e) => e.models.length > 0)).toBe(true);

describe("OCR of scanned pages", () => {
  it("reads a scanned page with the vision model, streams progress, and serves the reading from cache afterwards", async () => {
    const calls: { prompt: string; image: string }[] = [];
    const { app } = await bootApp({ ollama: visionOllama(calls) });

    // The engine scan finishes shortly after start; until then no vision model is known.
    await engineScanned(app);
    const first = (await (await postPdf(app.url, "/api/documents/extract", MIXED)).json()) as ExtractedDocument;
    expect(first).toMatchObject({ ocrModel: "qwen3-vl:8b", scannedPages: [2], ocrPages: [] });

    const events = await readSse<DocumentOcrEvent>(await postPdf(app.url, "/api/documents/ocr", MIXED));
    expect(events.filter((e) => e.type === "progress")).toEqual([
      { type: "progress", done: 0, total: 1, model: "qwen3-vl:8b" },
      { type: "progress", done: 1, total: 1, model: "qwen3-vl:8b" },
    ]);
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    const doc = (done as Extract<DocumentOcrEvent, { type: "done" }>).document;
    expect(doc).toMatchObject({ scannedPages: [], ocrPages: [2], ocrModel: "qwen3-vl:8b" });
    expect(doc.text).toContain("[page 1]\nIntroduction");
    expect(doc.text).toContain("[page 2 · scanned, read by OCR]\nFigure 2: 42 cats");

    expect(calls).toHaveLength(1);
    expect(calls[0]!.image.startsWith(PNG_BASE64_PREFIX)).toBe(true);
    expect(calls[0]!.prompt).toMatch(/^Transcribe all text on this scanned page exactly/);

    const again = (await (await postPdf(app.url, "/api/documents/extract", MIXED)).json()) as ExtractedDocument;
    expect(again).toMatchObject({ scannedPages: [], ocrPages: [2] });
    expect(again.text).toContain("Figure 2: 42 cats");
    expect(calls).toHaveLength(1); // cached by content hash: no second model call
  });

  it("refuses OCR plainly when no vision model is installed", async () => {
    const { app } = await bootApp(); // the default fake has one text-only model
    const res = await postPdf(app.url, "/api/documents/ocr", MIXED);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { message: string }).message).toMatch(/needs a model that can read images/);
  });

  it("folder indexing reads scans once, and task file reads then include them", async () => {
    const calls: { prompt: string; image: string }[] = [];
    const { app } = await bootApp({ ollama: visionOllama(calls) });
    const dir = tempDir("co-ocr-ws-");
    writeFileSync(path.join(dir, "scan.pdf"), MIXED);
    const wsId = await createWorkspace(app, dir, true);
    await engineScanned(app);
    expect(((await (await postPdf(app.url, "/api/documents/extract", MIXED)).json()) as ExtractedDocument).ocrModel).toBe("qwen3-vl:8b");

    const index = async () => (await (await postJson(app, `/api/workspaces/${wsId}/index`)).json()) as { chunksIndexed: number; scannedPagesUnread: number };
    expect(await index()).toMatchObject({ chunksIndexed: 2, scannedPagesUnread: 0 });
    expect(await index()).toMatchObject({ chunksIndexed: 2, scannedPagesUnread: 0 });
    expect(calls).toHaveLength(1);

    const pdf = await extractPdfText(MIXED);
    const cache = new Map([[2, "Figure 2: 42 cats"]]);
    const read = await fsRead.run({ path: "scan.pdf" }, { rootReal: dir, readOnly: true, signal: new AbortController().signal, ocrCache: (sha) => (sha === pdf.sha256 ? cache : new Map()) });
    expect(read).toContain("[page 2 · scanned, read by OCR]\nFigure 2: 42 cats");
  });
});

describe("tables and dedicated OCR models", () => {
  const row = (...cells: string[]) => cells.map((text, i) => ({ x: i * 110, text }));
  const TABLE = makePdf([
    ["An ordinary paragraph of text.", "Another line of the same paragraph."],
    ["Table 1", row("Model", "Recall", "Cost"), row("A", "61", "4.5"), row("B", "74", "9.1"), row("C", "80", "1,200"), row("D", "81", "12")],
  ]);

  it("prefers a model made for reading pages, with its own short prompts", () => {
    const scan = [status([{ id: "tiny-vl:2b", sizeBytes: 1e9, capabilities: ["vision"] }, { id: "glm-ocr:latest", sizeBytes: 2.7e9, capabilities: ["vision"] }])];
    expect(pickVisionModel(scan)?.model).toBe("glm-ocr:latest");
    expect([ocrPrompt("glm-ocr:latest", "page"), ocrPrompt("glm-ocr:latest", "table")]).toEqual(["Text Recognition:", "Table Recognition:"]);
    expect(ocrPrompt("qwen3-vl:8b", "table")).toContain("leave a cell empty");
  });

  it("finds the page with a table, not the one with paragraphs", async () => {
    expect((await extractPdfText(TABLE)).tablePages).toEqual([2]);
  });

  it("marks digits the page's own text doesn't have", () => {
    expect(markUnmatchedNumbers("| A | 61 | 4.6 | 1200 |", "A 61 4.5 1,200")).toBe("| A | 61 | 4.6(?) | 1200 |");
  });

  it("reads tables only when asked, keeps the page text, and remembers the reading", async () => {
    const calls: string[] = [];
    const { app } = await bootApp({
      ollama: fakeOllama({
        models: [{ name: "qwen3-vl:8b", size: 6e9 }],
        chat: (_req, raw, res) => {
          calls.push((JSON.parse(raw) as { messages: { content: string }[] }).messages[0]!.content);
          res.end(ndjson([{ message: { content: "| Model | Recall |\n|---|---|\n| A | 67 |" } }, { done: true, eval_count: 9 }]));
        },
      }),
    });
    const extract = async () => (await (await postPdf(app.url, "/api/documents/extract", TABLE)).json()) as ExtractedDocument;
    await engineScanned(app);
    expect((await extract()).ocrModel).toBe("qwen3-vl:8b");
    expect((await extract()).tablePages).toEqual([2]);
    expect(calls).toEqual([]);
    const events = await readSse<DocumentOcrEvent>(await postPdf(app.url, "/api/documents/ocr?tables=1", TABLE));
    const done = events.at(-1);
    const doc = done?.type === "done" ? done.document : null;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/^Transcribe every table/);
    expect(doc?.text).toMatch(/\[page 2\]\nTable 1[\s\S]*Tables on page 2[\s\S]*\| A \| 67\(\?\) \|/);
    expect(doc?.tablePages).toEqual([]);
    expect((await extract()).text).toBe(doc?.text);
  });
});
