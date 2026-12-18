import type { ExtractedDocument } from "@co/core";

/** The catalog's small image-reading model, offered when nothing installed can read page pictures. */
export const SUGGESTED_VISION_MODEL = { tag: "qwen3-vl:8b", label: "Qwen 3 VL 8B", size: "about 6 GB" } as const;

/** What the note's button does: download the image-reading model, or open Folders to make a long PDF searchable. */
export type AttachAction = "get-image-model" | "add-folder" | "read-tables";

/**
 * What the composer says after a PDF is read, whether there is anything to attach, and the one action that helps.
 * Page pictures (scans) are named instead of silently missing; pages read from pictures are flagged, because an
 * image-reading model can get numbers and names wrong.
 */
export function pdfAttachNote(name: string, doc: ExtractedDocument): { attach: boolean; message: string | null; action: AttachAction | null } {
  const unread = doc.scannedPages.length;
  const read = doc.ocrPages.length;
  const pages = (n: number) => `${n} page${n === 1 ? "" : "s"}`;
  if (doc.numPages === 0 || (unread >= doc.numPages && read === 0)) {
    return doc.ocrModel
      ? { attach: false, message: `${name} is made of page pictures, and they couldn't be read.`, action: null }
      : { attach: false, message: `${name} is made of page pictures, so there's no text to read yet. Reading them needs a model that can read images.`, action: "get-image-model" };
  }
  const parts: string[] = [];
  let action: AttachAction | null = null;
  if (read > 0) parts.push(`${pages(read)} read from page pictures by ${doc.ocrModel ?? "the image-reading model"}: check numbers and names against the PDF.`);
  if (unread > 0) {
    if (doc.ocrModel) {
      parts.push(`${unread} of ${doc.numPages} picture pages weren't read (over the limit for one attachment, or the model failed on them).`);
    } else {
      parts.push(`${unread} of ${doc.numPages} pages ${unread === 1 ? "is a picture" : "are pictures"} of a page, so the model won't see ${unread === 1 ? "it" : "them"}.`);
      action = "get-image-model";
    }
  }
  if (doc.truncated) {
    parts.push("This PDF is long, so only the first part is attached. Ask about one part (for example 'summarise chapter 3'), or add its folder to search all of it.");
    action ??= "add-folder";
  }
  const tables = doc.tablePages.length;
  if (tables > 0 && doc.ocrModel && !action) {
    parts.push(`${tables === 1 ? `Page ${doc.tablePages[0]} seems` : `${pages(tables)} seem`} to have a table, and its columns can get lost in the text. ${doc.ocrModel} can read ${tables === 1 ? "it" : "them"} from the page image.`);
    action = "read-tables";
  }
  return { attach: true, message: parts.length ? parts.join(" ") : null, action };
}

export const ATTACH_ACTION_LABELS: Readonly<Record<AttachAction, string>> = {
  "get-image-model": `Get ${SUGGESTED_VISION_MODEL.label} (${SUGGESTED_VISION_MODEL.size})`,
  "add-folder": "Add its folder",
  "read-tables": "Read the tables",
};
