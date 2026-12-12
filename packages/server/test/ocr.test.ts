import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DocumentOcrEvent, ExtractedDocument, ProviderStatus } from "@co/core";
import { cleanTranscription, pickVisionModel } from "../src/ocr.ts";
import { extractPdfText } from "../src/pdf.ts";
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

describe("OCR of scanned pages", () => {
  it("reads a scanned page with the vision model, streams progress, and serves the reading from cache afterwards", async () => {
    const calls: { prompt: string; image: string }[] = [];
    const { app } = await bootApp({ ollama: visionOllama(calls) });

    // The engine scan finishes shortly after start; until then no vision model is known.
    let first!: ExtractedDocument;
    await expect
      .poll(async () => {
        first = (await (await postPdf(app.url, "/api/documents/extract", MIXED)).json()) as ExtractedDocument;
        return first.ocrModel;
      })
      .toBe("qwen3-vl:8b");
    expect(first).toMatchObject({ scannedPages: [2], ocrPages: [] });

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
    await expect.poll(async () => ((await (await postPdf(app.url, "/api/documents/extract", MIXED)).json()) as ExtractedDocument).ocrModel).toBe("qwen3-vl:8b");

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
