import { describe, expect, it } from "vitest";
import type { ExtractedDocument } from "@co/core";
import { pdfAttachNote } from "../src/lib/attach-note.ts";

const doc = (over: Partial<ExtractedDocument>): ExtractedDocument => ({
  text: "[page 1]\nhi",
  numPages: 3,
  scannedPages: [], tablePages: [],
  truncated: false,
  title: null,
  ocrPages: [],
  ocrModel: null,
  ...over,
});

describe("pdfAttachNote", () => {
  it("attaches a normal PDF without a note or action", () => {
    expect(pdfAttachNote("a.pdf", doc({}))).toEqual({ attach: true, message: null, action: null });
  });

  it("without an image-reading model: names the picture pages and offers the download", () => {
    expect(pdfAttachNote("a.pdf", doc({ scannedPages: [2] }))).toEqual({
      attach: true,
      message: "1 of 3 pages is a picture of a page, so the model won't see it.",
      action: "get-image-model",
    });
    expect(pdfAttachNote("a.pdf", doc({ numPages: 5, scannedPages: [2, 4] })).message).toBe("2 of 5 pages are pictures of a page, so the model won't see them.");
  });

  it("attaches nothing from an all-picture PDF nobody could read, and still offers the download", () => {
    expect(pdfAttachNote("scan.pdf", doc({ scannedPages: [1, 2, 3] }))).toEqual({
      attach: false,
      message: "scan.pdf is made of page pictures, so there's no text to read yet. Reading them needs a model that can read images.",
      action: "get-image-model",
    });
    expect(pdfAttachNote("scan.pdf", doc({ scannedPages: [1, 2, 3], ocrModel: "qwen3-vl:8b" }))).toEqual({ attach: false, message: "scan.pdf is made of page pictures, and they couldn't be read.", action: null });
  });

  it("flags pages read from pictures, and turns a long PDF into an action", () => {
    expect(pdfAttachNote("scan.pdf", doc({ ocrPages: [1, 2, 3], ocrModel: "qwen3-vl:8b" }))).toEqual({
      attach: true,
      message: "3 pages read from page pictures by qwen3-vl:8b: check numbers and names against the PDF.",
      action: null,
    });
    expect(pdfAttachNote("book.pdf", doc({ truncated: true }))).toEqual({
      attach: true,
      message: "This PDF is long, so only the first part is attached. Ask about one part (for example 'summarise chapter 3'), or add its folder to search all of it.",
      action: "add-folder",
    });
    // the model download matters more than the folder when both apply
    expect(pdfAttachNote("mixed.pdf", doc({ scannedPages: [3], truncated: true })).action).toBe("get-image-model");
  });
});

describe("tables in a PDF", () => {
  it("offers to read them from the page image only when a model can, and after more urgent notes", () => {
    const withTable = doc({ numPages: 9, tablePages: [4], ocrModel: "glm-ocr" });
    expect(pdfAttachNote("a.pdf", withTable)).toMatchObject({ attach: true, action: "read-tables", message: expect.stringContaining("Page 4 seems to have a table") });
    expect(pdfAttachNote("a.pdf", { ...withTable, ocrModel: null })).toMatchObject({ message: null, action: null });
    expect(pdfAttachNote("a.pdf", { ...withTable, truncated: true }).action).toBe("add-folder");
  });
});
