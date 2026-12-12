import type { ExtractedDocument } from "@co/core";

/** The catalog's small vision model, suggested when nothing installed can read scans. */
export const SUGGESTED_VISION_MODEL = "Qwen 3 VL 8B";

/**
 * What the composer says after a PDF is read, and whether there is anything to attach. Scanned pages are named
 * instead of silently missing; pages read by OCR are flagged, because a vision model's reading can be wrong in
 * numbers and names.
 */
export function pdfAttachNote(name: string, doc: ExtractedDocument): { attach: boolean; message: string | null } {
  const unread = doc.scannedPages.length;
  const read = doc.ocrPages.length;
  const pages = (n: number) => `${n} page${n === 1 ? "" : "s"}`;
  if (doc.numPages === 0 || (unread >= doc.numPages && read === 0)) {
    return {
      attach: false,
      message: doc.ocrModel
        ? `${name} is a scanned PDF, and its pages couldn't be read.`
        : `${name} is a scanned PDF: its pages are images with no text. Install a vision model (${SUGGESTED_VISION_MODEL} in the Model Catalog) to read scans.`,
    };
  }
  const parts: string[] = [];
  if (read > 0) parts.push(`${pages(read)} read from scans by ${doc.ocrModel ?? "the vision model"}: check numbers and names against the PDF.`);
  if (unread > 0) {
    parts.push(
      doc.ocrModel
        ? `${unread} of ${doc.numPages} scanned pages weren't read (over the limit for one attachment, or the model failed on them).`
        : `${unread} of ${doc.numPages} pages ${unread === 1 ? "is a scanned image" : "are scanned images"}, so the model won't see ${unread === 1 ? "it" : "them"}. Install a vision model (${SUGGESTED_VISION_MODEL}) to read scans.`,
    );
  }
  if (doc.truncated) parts.push("Only the first part fits in one message; add its folder under Project folders to search all of it.");
  return { attach: true, message: parts.length ? parts.join(" ") : null };
}
