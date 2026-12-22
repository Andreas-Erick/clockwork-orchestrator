import { AppError, type DocumentOcrEvent, type ExtractedDocument } from "@co/core";
import { openSse, readRawBody, sendJson, type Route } from "./http.ts";
import type { OcrService } from "./ocr.ts";
import { MAX_PDF_BYTES, extractPdfText, formatPdfText, unreadScans, type PdfText } from "./pdf.ts";

/** Attachments carry at most this much text (ChatAttachment allows 800,000; this leaves room for the note). */
export const MAX_ATTACHMENT_TEXT = 750_000;
/** Scanned pages OCR'd for one chat attachment; a long scanned book belongs in a project folder instead. */
export const MAX_ATTACHMENT_OCR_PAGES = 60;

function toDocument(pdf: PdfText, ocrTexts: ReadonlyMap<number, string>, tables: ReadonlyMap<number, string>, ocrModel: string | null): ExtractedDocument {
  let text = formatPdfText(pdf, ocrTexts, tables);
  let truncated = pdf.truncated;
  if (text.length > MAX_ATTACHMENT_TEXT) {
    text = `${text.slice(0, MAX_ATTACHMENT_TEXT)}\n\n[The rest of this PDF was cut: an attachment holds up to ${MAX_ATTACHMENT_TEXT.toLocaleString("en-US")} characters. Add its folder under Project folders to search all of it.]`;
    truncated = true;
  }
  return {
    text,
    numPages: pdf.numPages,
    scannedPages: unreadScans(pdf, ocrTexts),
    truncated,
    tablePages: pdf.tablePages.filter((n) => !tables.has(n)),
    title: pdf.title,
    ocrPages: pdf.scannedPages.filter((n) => ocrTexts.has(n)),
    ocrModel,
  };
}

export function buildDocumentRoutes(ocr: OcrService): Route[] {
  return [
    {
      method: "POST",
      pattern: /^\/api\/documents\/extract$/,
      handler: async ({ req, res, signal }) => {
        const bytes = await readRawBody(req, { types: ["application/pdf"], maxBytes: MAX_PDF_BYTES });
        const pdf = await extractPdfText(bytes, { signal });
        // Pages read before (in chat or by folder search) come back already transcribed.
        sendJson(res, 200, toDocument(pdf, ocr.cached(pdf.sha256), ocr.cached(pdf.sha256, "table"), ocr.model()?.model ?? null));
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/documents\/ocr$/,
      handler: async ({ req, res, signal, url }) => {
        // ?tables=1 reads the tables of ordinary pages instead of the scanned pages.
        const kind = url.searchParams.get("tables") === "1" ? "table" : "page";
        const bytes = await readRawBody(req, { types: ["application/pdf"], maxBytes: MAX_PDF_BYTES });
        const pdf = await extractPdfText(bytes, { signal });
        if (!ocr.model()) throw new AppError("validation_failed", "Reading page pictures needs a model that can read images. Download Qwen 3 VL 8B (about 6 GB) under Menu, AI models, then try again.");
        const sse = openSse<DocumentOcrEvent>(res);
        try {
          const result = await ocr.read({
            kind,
            bytes,
            sha256: pdf.sha256,
            pages: kind === "table" ? pdf.tablePages : pdf.scannedPages,
            signal,
            maxPages: MAX_ATTACHMENT_OCR_PAGES,
            onProgress: (done, total) => sse.send({ type: "progress", done, total, model: ocr.model()?.model ?? "" }),
          });
          sse.send({ type: "done", document: toDocument(pdf, kind === "page" ? result.texts : ocr.cached(pdf.sha256), kind === "table" ? result.texts : ocr.cached(pdf.sha256, "table"), result.model) });
        } catch (err) {
          if (!signal.aborted) sse.send({ type: "error", message: err instanceof AppError ? err.message : "Reading the scanned pages failed." });
        } finally {
          sse.end();
        }
      },
    },
  ];
}
