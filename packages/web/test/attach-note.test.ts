import { describe, expect, it } from "vitest";
import type { ExtractedDocument } from "@co/core";
import { pdfAttachNote } from "../src/lib/attach-note.ts";

const doc = (over: Partial<ExtractedDocument>): ExtractedDocument => ({
  text: "[page 1]\nhi",
  numPages: 3,
  scannedPages: [],
  truncated: false,
  title: null,
  ocrPages: [],
  ocrModel: null,
  ...over,
});

describe("pdfAttachNote", () => {
  it("attaches a normal PDF without a note", () => {
    expect(pdfAttachNote("a.pdf", doc({}))).toEqual({ attach: true, message: null });
  });

  it("without a vision model: names the skipped scans and suggests one, with the right grammar", () => {
    expect(pdfAttachNote("a.pdf", doc({ scannedPages: [2], truncated: true })).message).toBe(
      "1 of 3 pages is a scanned image, so the model won't see it. Install a vision model (Qwen 3 VL 8B) to read scans. Only the first part fits in one message; add its folder under Project folders to search all of it.",
    );
    expect(pdfAttachNote("a.pdf", doc({ numPages: 5, scannedPages: [2, 4] })).message).toBe(
      "2 of 5 pages are scanned images, so the model won't see them. Install a vision model (Qwen 3 VL 8B) to read scans.",
    );
  });

  it("attaches nothing from an all-scan PDF nobody could read", () => {
    expect(pdfAttachNote("scan.pdf", doc({ scannedPages: [1, 2, 3] }))).toEqual({
      attach: false,
      message: "scan.pdf is a scanned PDF: its pages are images with no text. Install a vision model (Qwen 3 VL 8B in the Model Catalog) to read scans.",
    });
  });

  it("flags pages read by OCR, and any scans still unread", () => {
    expect(pdfAttachNote("scan.pdf", doc({ ocrPages: [1, 2, 3], ocrModel: "qwen3-vl:8b" }))).toEqual({
      attach: true,
      message: "3 pages read from scans by qwen3-vl:8b: check numbers and names against the PDF.",
    });
    expect(pdfAttachNote("scan.pdf", doc({ ocrPages: [1], scannedPages: [2, 3], ocrModel: "qwen3-vl:8b" })).message).toBe(
      "1 page read from scans by qwen3-vl:8b: check numbers and names against the PDF. 2 of 3 scanned pages weren't read (over the limit for one attachment, or the model failed on them).",
    );
  });
});
