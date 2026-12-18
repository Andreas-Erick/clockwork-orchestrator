import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFile, stat } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { AppError } from "@co/core";

/**
 * PDF text extraction with Mozilla pdf.js. PDFs are untrusted, often large and sometimes deliberately malformed, so
 * parsing runs in a worker thread with a memory cap and a deadline, and is terminated if it overruns, the same way
 * model-chosen regexes run. Pages without a text layer (scans) are reported, so callers can say so instead of
 * pretending the document is empty.
 */
export const MAX_PDF_BYTES = 64 * 1024 * 1024;
const MAX_PAGES = 2_000;
const MAX_CHARS = 3_000_000;
const EXTRACT_TIMEOUT_MS = 90_000;
/** A page with fewer non-space characters than this is treated as an image (a scan). */
const SCANNED_PAGE_CHARS = 16;

export interface PdfText {
  /** SHA-256 of the file, the key for cached OCR. */
  readonly sha256: string;
  readonly numPages: number;
  /** Text of each extracted page, in order (page 1 first). */
  readonly pages: readonly string[];
  /** 1-based numbers of pages with no usable text layer. */
  readonly scannedPages: readonly number[];
  /** 1-based numbers of pages that seem to hold a table, whose columns plain text extraction loses. */
  readonly tablePages: readonly number[];
  readonly title: string | null;
  /** True when the page or character cap stopped extraction early. */
  readonly truncated: boolean;
}

/**
 * Rows of a table share column positions. Text items on one line are joined into cells wherever the gap is wide, and
 * a page counts as having a table when at least four nearby lines have three or more cells that line up.
 */
const TABLE_DETECTOR = `
function looksLikeTable(items) {
  const lines = [];
  for (const it of items) {
    if (typeof it.str !== "string" || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], size = Math.abs(it.transform[3]) || Math.abs(it.transform[0]) || 10;
    let line = lines.find((l) => Math.abs(l.y - y) < size * 0.4);
    if (!line) lines.push((line = { y, size, parts: [] }));
    line.parts.push({ x, end: x + (it.width || 0) });
  }
  lines.sort((a, b) => b.y - a.y);
  const rows = lines.map((l) => {
    const cells = [];
    for (const p of l.parts.sort((a, b) => a.x - b.x)) {
      const last = cells[cells.length - 1];
      if (last && p.x - last.end < l.size * 1.2) last.end = Math.max(last.end, p.end);
      else cells.push({ x: p.x, end: p.end });
    }
    return cells;
  });
  const aligned = (a, b) => b.filter((c) => a.some((d) => Math.abs(c.x - d.x) < 4 || Math.abs(c.end - d.end) < 4)).length;
  let run = 1, gap = 0, previous = null;
  for (const cells of rows) {
    if (cells.length >= 3) {
      if (previous && aligned(previous, cells) >= 3) { if (++run >= 4) return true; }
      else run = 1;
      previous = cells;
      gap = 0;
    } else if (++gap > 2) { previous = null; run = 1; }
  }
  return false;
}
`;

const WORKER_SOURCE = `${TABLE_DETECTOR}
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  try {
    const pdfjs = await import(workerData.pdfUrl);
    // pdf.js runs its parser on this thread instead of spawning its own worker.
    globalThis.pdfjsWorker = await import(workerData.workerUrl);
    const task = pdfjs.getDocument({
      data: new Uint8Array(workerData.bytes),
      disableFontFace: true,
      useSystemFonts: false,
      disableAutoFetch: true,
      disableStream: true,
      stopAtErrors: false,
      verbosity: 0,
    });
    const doc = await task.promise;
    const pages = [];
    const scanned = [];
    const tables = [];
    let total = 0;
    let truncated = doc.numPages > workerData.maxPages;
    for (let n = 1; n <= Math.min(doc.numPages, workerData.maxPages); n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) {
        if (typeof item.str !== "string") continue;
        text += item.str;
        if (item.hasEOL) text += "\\n";
      }
      text = text.split("\\n").map((l) => l.trimEnd()).join("\\n").trim();
      if (text.replace(/\\s+/g, "").length < workerData.scannedChars) scanned.push(n);
      else if (looksLikeTable(content.items)) tables.push(n);
      pages.push(text);
      page.cleanup();
      total += text.length;
      if (total > workerData.maxChars) {
        truncated = n < doc.numPages;
        break;
      }
    }
    let title = null;
    try {
      const meta = await doc.getMetadata();
      const t = meta && meta.info && meta.info.Title;
      title = typeof t === "string" && t.trim() ? t.trim().slice(0, 300) : null;
    } catch {}
    parentPort.postMessage({ ok: true, numPages: doc.numPages, pages, scanned, tables, title, truncated });
    await doc.destroy();
  } catch (err) {
    parentPort.postMessage({ ok: false, name: err && err.name ? String(err.name) : "Error", message: String((err && err.message) || err) });
  }
})();
`;

const requireHere = createRequire(import.meta.url);
let moduleUrls: { pdfUrl: string; workerUrl: string } | null = null;
function pdfjsUrls(): { pdfUrl: string; workerUrl: string } {
  moduleUrls ??= {
    pdfUrl: pathToFileURL(requireHere.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href,
    workerUrl: pathToFileURL(requireHere.resolve("pdfjs-dist/legacy/build/pdf.worker.mjs")).href,
  };
  return moduleUrls;
}

export function looksLikePdf(bytes: Uint8Array): boolean {
  // The header may follow a little junk; readers accept it within the first 1 KB.
  return Buffer.from(bytes.subarray(0, 1024)).includes("%PDF-");
}

export const isPdfPath = (p: string): boolean => /\.pdf$/i.test(p);

/** Rasterises pages for OCR: each page scaled so its longer side is at most this many pixels (legible, bounded). */
const RENDER_MAX_SIDE = 1_600;
const RENDER_TIMEOUT_MS = 120_000;

const RENDER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  try {
    const pdfjs = await import(workerData.pdfUrl);
    globalThis.pdfjsWorker = await import(workerData.workerUrl);
    const doc = await pdfjs.getDocument({ data: new Uint8Array(workerData.bytes), disableFontFace: true, useSystemFonts: false, verbosity: 0, stopAtErrors: false }).promise;
    const images = {};
    for (const n of workerData.pages) {
      if (n < 1 || n > doc.numPages) continue;
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(2, workerData.maxSide / Math.max(base.width, base.height));
      const viewport = page.getViewport({ scale });
      const { canvas, context } = doc.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context, viewport, canvas }).promise;
      images[n] = Buffer.from(canvas.toBuffer("image/png")).toString("base64");
      doc.canvasFactory.destroy({ canvas, context });
      page.cleanup();
    }
    parentPort.postMessage({ ok: true, images });
    await doc.destroy();
  } catch (err) {
    parentPort.postMessage({ ok: false, name: err && err.name ? String(err.name) : "Error", message: String((err && err.message) || err) });
  }
})();
`;

interface WorkerReply {
  readonly ok: boolean;
  readonly name?: string;
  readonly message?: string;
}

/** Runs one pdf.js job in a fresh worker with a heap cap, an empty environment and a deadline; always terminates it. */
async function runPdfWorker<R extends WorkerReply>(source: string, bytes: Uint8Array, data: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<R> {
  if (bytes.byteLength > MAX_PDF_BYTES) throw new AppError("payload_too_large", `That PDF is larger than ${MAX_PDF_BYTES / 1024 / 1024} MB.`);
  if (!looksLikePdf(bytes)) throw new AppError("validation_failed", "That file isn't a PDF.");
  const copy = new Uint8Array(bytes).buffer; // a standalone buffer the worker can own
  const worker = new Worker(source, {
    eval: true,
    workerData: { ...pdfjsUrls(), ...data, bytes: copy },
    transferList: [copy],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 768 },
  });
  worker.unref();
  try {
    const reply = await new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => reject(new AppError("timeout", `Reading the PDF took over ${timeoutMs / 1000} s, so it was stopped.`)), timeoutMs);
      const onAbort = () => reject(new AppError("aborted", "Reading the PDF was cancelled."));
      signal?.addEventListener("abort", onAbort, { once: true });
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      worker.once("message", (m: R) => (done(), resolve(m)));
      worker.once("error", (err) => (done(), reject(new AppError("validation_failed", `Couldn't read that PDF: ${err.message}`, { cause: err }))));
      worker.once("exit", (code) => (done(), reject(new AppError("validation_failed", "Couldn't read that PDF. It may be too large or damaged; try saving it again from the program that made it."))));
    });
    if (!reply.ok) {
      if (reply.name === "PasswordException") throw new AppError("validation_failed", "That PDF is password-protected. Remove the password, then try again.");
      throw new AppError("validation_failed", `Couldn't read that PDF: ${(reply.message ?? "unknown error").slice(0, 200)}`);
    }
    return reply;
  } finally {
    void worker.terminate();
  }
}

export const pdfHash = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export async function extractPdfText(bytes: Uint8Array, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<PdfText> {
  const reply = await runPdfWorker<WorkerReply & { numPages?: number; pages?: string[]; scanned?: number[]; tables?: number[]; title?: string | null; truncated?: boolean }>(
    WORKER_SOURCE,
    bytes,
    { maxPages: MAX_PAGES, maxChars: MAX_CHARS, scannedChars: SCANNED_PAGE_CHARS },
    opts.timeoutMs ?? EXTRACT_TIMEOUT_MS,
    opts.signal,
  );
  return {
    sha256: pdfHash(bytes),
    numPages: reply.numPages ?? 0,
    pages: reply.pages ?? [],
    scannedPages: reply.scanned ?? [],
    tablePages: reply.tables ?? [],
    title: reply.title ?? null,
    truncated: reply.truncated ?? false,
  };
}

/** PNG renderings (base64) of the given 1-based pages, for a vision model to read. */
export async function renderPdfPages(bytes: Uint8Array, pages: readonly number[], opts: { signal?: AbortSignal } = {}): Promise<Map<number, string>> {
  const reply = await runPdfWorker<WorkerReply & { images?: Record<string, string> }>(RENDER_SOURCE, bytes, { pages: [...pages], maxSide: RENDER_MAX_SIDE }, RENDER_TIMEOUT_MS, opts.signal);
  return new Map(Object.entries(reply.images ?? {}).map(([n, b64]) => [Number(n), b64]));
}

/** Marks numbers an image reading has that the page's text layer doesn't: likely misread digits. */
export function markUnmatchedNumbers(reading: string, textLayer: string): string {
  const plain = (n: string) => n.replace(/,(?=\d{3})/g, "");
  const known = new Set([...textLayer.matchAll(/\d[\d.,]*\d|\d/g)].map((m) => plain(m[0])));
  return reading.replace(/\d[\d.,]*\d|\d/g, (n) => (known.has(plain(n)) ? n : `${n}(?)`));
}

const pageList = (pages: readonly number[]) => (pages.length > 12 ? `${pages.slice(0, 12).join(", ")} and ${pages.length - 12} more` : pages.join(", "));

/** Scanned pages that OCR hasn't read: these are still missing from the text. */
export const unreadScans = (r: PdfText, ocr: ReadonlyMap<number, string> = new Map()): number[] => r.scannedPages.filter((n) => !ocr.has(n));

/**
 * The text a model reads: each page under a "[page N]" marker so answers can cite pages. A scanned page read by
 * OCR is marked as such (a vision model's reading can be wrong in numbers and names). Scanned pages nobody has read
 * yet, and a document cut short, get a plain note instead of silently missing.
 */
export function formatPdfText(r: PdfText, ocr: ReadonlyMap<number, string> = new Map(), tables: ReadonlyMap<number, string> = new Map()): string {
  const notes: string[] = [];
  const missing = unreadScans(r, ocr);
  if (missing.length === r.numPages && r.numPages > 0) notes.push(
      r.numPages === 1
        ? "[This PDF is scanned: its page has no text layer, so no text could be read.]"
        : `[This PDF is scanned: none of its ${r.numPages} pages has a text layer, so no text could be read.]`,
    );
  else if (missing.length) {
    const one = missing.length === 1;
    notes.push(`[${one ? "Page" : "Pages"} ${pageList(missing)} ${one ? "is a scanned image" : "are scanned images"} with no text layer; ${one ? "its" : "their"} content isn't included.]`);
  }
  if (r.truncated) notes.push(`[Only the first ${r.pages.length} of ${r.numPages} pages were read.]`);
  const body = r.pages
    .map((text, i) => ({ text, n: i + 1 }))
    .map((p) => {
      const read = ocr.get(p.n);
      if (read !== undefined && r.scannedPages.includes(p.n)) return `[page ${p.n} · scanned, read by OCR]\n${read}`;
      const table = tables.get(p.n);
      const readTable = table ? `\n\n(Tables on page ${p.n}, read from the page image. (?) marks a number that isn't in the page's own text.)\n${markUnmatchedNumbers(table, p.text)}` : "";
      return !r.scannedPages.includes(p.n) || p.text ? `[page ${p.n}]\n${p.text}${readTable}` : "";
    })
    .filter(Boolean)
    .join("\n\n");
  return [...notes, body].filter(Boolean).join("\n\n");
}

/** Recently read workspace PDFs, keyed by path, size and modification time, so repeated reads and searches are cheap. */
const fileCache = new Map<string, PdfText>();
const FILE_CACHE_ENTRIES = 24;

export async function extractPdfFile(file: string, signal?: AbortSignal): Promise<PdfText> {
  const info = await stat(file);
  if (info.size > MAX_PDF_BYTES) throw new AppError("payload_too_large", `That PDF is larger than ${MAX_PDF_BYTES / 1024 / 1024} MB.`);
  const key = `${file}\0${info.size}\0${info.mtimeMs}`;
  const hit = fileCache.get(key);
  if (hit) {
    fileCache.delete(key);
    fileCache.set(key, hit); // most recently used last
    return hit;
  }
  const result = await extractPdfText(await readFile(file), signal ? { signal } : {});
  fileCache.set(key, result);
  while (fileCache.size > FILE_CACHE_ENTRIES) fileCache.delete(fileCache.keys().next().value!);
  return result;
}
