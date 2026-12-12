import type { DatabaseSync } from "node:sqlite";
import { AppError, isAbortError, type ModelRef, type ProviderStatus } from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import { renderPdfPages } from "./pdf.ts";
import type { EngineScheduler } from "./scheduler.ts";

/**
 * OCR for scanned PDF pages (ADR-0010): pages are rendered with pdf.js and read by a local vision model, one page
 * per call through the engine scheduler. Readings are cached in SQLite by the file's SHA-256 and page number, so
 * a document is read once and then shared by chat, folder search and the task tools.
 */

/** Pages rendered per worker run: bounds memory (each PNG is up to ~1600×2070) while amortising pdf.js start-up. */
const RENDER_BATCH = 4;
const PAGE_TIMEOUT_MS = 180_000;
const NO_TEXT = "[no text]";

export const OCR_PROMPT = [
  "Transcribe all text on this scanned page exactly as written, in reading order.",
  "Keep headings and paragraphs. Write tables as Markdown tables and equations in LaTeX.",
  "Do not summarise, translate, correct or add commentary.",
  `If the page has no text, reply with ${NO_TEXT}.`,
].join(" ");

const VISION_NAME = /(^|[-_:/.])(vl|vision|llava|minicpm-v|pixtral|moondream)([-_:/.]|\d|$)/i;

/** A vision-capable installed model: the engine's own capability flag first, a name hint for engines that don't report one. */
export function pickVisionModel(scan: readonly ProviderStatus[]): ModelRef | null {
  const candidates = scan
    .filter((e) => e.reachable)
    .flatMap((e) =>
      e.models
        .filter((m) => !m.isEmbeddingOnly && (m.capabilities ? m.capabilities.includes("vision") : VISION_NAME.test(m.id)))
        .map((m) => ({ provider: e.id, model: m.id, size: m.sizeBytes ?? Number.MAX_SAFE_INTEGER })),
    );
  // The smallest one: OCR is many short calls, and a dedicated small VL model reads print about as well as a large one.
  candidates.sort((a, b) => a.size - b.size);
  const best = candidates[0];
  return best ? { provider: best.provider, model: best.model } : null;
}

/** Strips what models wrap transcriptions in (code fences), and maps the no-text marker to empty. */
export function cleanTranscription(raw: string): string {
  let text = raw.trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```$/i.exec(text);
  if (fenced?.[1] !== undefined) text = fenced[1].trim();
  return text === NO_TEXT ? "" : text;
}

export interface OcrResult {
  /** Page number to transcription ("" for a page with no text). */
  readonly texts: Map<number, string>;
  readonly model: string | null;
  /** Requested pages left unread: over the page cap, or the model failed on them. */
  readonly unread: number[];
}

export interface OcrService {
  model(): ModelRef | null;
  /** Readings already made for this file, by page. */
  cached(sha256: string): Map<number, string>;
  read(input: {
    bytes: Uint8Array;
    sha256: string;
    pages: readonly number[];
    signal: AbortSignal;
    /** At most this many uncached pages are read in this call (the rest are reported unread). */
    maxPages?: number;
    onProgress?: (done: number, total: number) => void;
  }): Promise<OcrResult>;
}

export function createOcrService(deps: { db: DatabaseSync; engines: EnginesService; scheduler: EngineScheduler; log: Logger }): OcrService {
  const { db, engines, scheduler, log } = deps;
  const selectAll = db.prepare("SELECT page, text FROM ocr_pages WHERE sha256 = ?");
  const upsert = db.prepare(
    "INSERT INTO ocr_pages (sha256, page, model, text, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (sha256, page) DO UPDATE SET model = excluded.model, text = excluded.text, created_at = excluded.created_at",
  );

  function cached(sha256: string): Map<number, string> {
    return new Map((selectAll.all(sha256) as { page: number; text: string }[]).map((r) => [r.page, r.text]));
  }

  async function readPage(ref: ModelRef, png: string, signal: AbortSignal): Promise<string> {
    const provider = engines.provider(ref.provider);
    if (!provider) throw new AppError("validation_failed", `Unknown engine "${ref.provider}".`);
    const caps = provider.capabilities(ref.model);
    return scheduler.enqueue(
      ref.provider,
      ref.model,
      async () => {
        const callSignal = AbortSignal.any([signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
        let text = "";
        for await (const ev of provider.chat(
          {
            model: ref.model,
            messages: [{ role: "user", content: OCR_PROMPT, images: [png] }],
            temperature: 0,
            maxTokens: 3_000,
            numCtx: 8_192,
            ...(caps.thinking ? { think: false } : {}),
          },
          callSignal,
        )) {
          if (ev.type === "text") text += ev.delta;
        }
        return cleanTranscription(text);
      },
      { signal },
    );
  }

  return {
    model: () => pickVisionModel(engines.lastScan()),
    cached,
    async read({ bytes, sha256, pages, signal, maxPages, onProgress }) {
      const texts = cached(sha256);
      const ref = pickVisionModel(engines.lastScan());
      const todo = pages.filter((n) => !texts.has(n));
      const batch = maxPages === undefined ? todo : todo.slice(0, maxPages);
      const unread = todo.filter((n) => !batch.includes(n));
      if (!ref || batch.length === 0) return { texts, model: ref?.model ?? null, unread: ref ? unread : todo };

      let done = 0;
      onProgress?.(0, batch.length);
      for (let i = 0; i < batch.length; i += RENDER_BATCH) {
        const group = batch.slice(i, i + RENDER_BATCH);
        const images = await renderPdfPages(bytes, group, { signal });
        for (const n of group) {
          const png = images.get(n);
          try {
            if (!png) throw new Error("page could not be rendered");
            const text = await readPage(ref, png, signal);
            upsert.run(sha256, n, ref.model, text, new Date().toISOString());
            texts.set(n, text);
          } catch (err) {
            if (signal.aborted || isAbortError(err)) throw err;
            unread.push(n);
            log.warn("ocr_page_failed", { page: n, reason: err instanceof AppError ? err.code : err instanceof Error ? err.name : "unknown" });
          }
          onProgress?.(++done, batch.length);
        }
      }
      return { texts, model: ref.model, unread: unread.sort((a, b) => a - b) };
    },
  };
}
