# ADR-0010: PDF text extraction with pdf.js in a terminable worker

Status: Accepted · Date: 2026-12-12

## Context

The main uses of the app are reading: summarising papers, reports and
books, research over them, and writing from them. Until now the app
couldn't read a PDF at all. Chat attachments were read as text in the
browser, and search indexing and the task file tools skipped PDFs.
PDFs are untrusted, often large, and sometimes deliberately malformed.
The machine has no Python.

## Options considered

1. **Extract in the browser** (pdf.js in the web UI). This would cover
   chat attachments only; folder search and tasks would still be blind.
2. **A native or Python tool** (poppler `pdftotext`, PyMuPDF). Good
   output, but another runtime to install and ship.
3. **Mozilla pdf.js on the server, in a worker thread.** Chosen. It is
   one implementation for all three paths, pure JavaScript, and
   maintained.

## Decision

[`pdf.ts`](../../packages/server/src/pdf.ts) runs pdf.js (`pdfjs-dist`
6.x, which no longer evaluates font code at runtime) inside a
`worker_threads` Worker with a 768 MB heap cap, an empty environment
and a 90 s deadline. It is terminated on overrun, just as model-chosen
regexes are. Limits: 64 MB, 2,000 pages and 3 million characters per
file.

- Each page's text is returned under a `[page N]` marker. A page
  without a text layer is named as a scan, never silently dropped.
- **Chat:** `POST /api/documents/extract` takes the raw PDF and returns
  its text for the attachment.
- **Search:** folder indexing chunks each page on its own under
  `paper.pdf#page=N`, with the PDF's title as each chunk's context, so a
  citation names the page.
- **Tasks:** `fs_read` returns the same marked text, and `fs_search`
  searches it. Hit line numbers match `fs_read` line ranges, and
  extracted text is cached by path, size and modification time.

## Consequences

- Scanned pages are read by OCR ([`ocr.ts`](../../packages/server/src/ocr.ts)).
  The same worker renders each page to a PNG (longer side at most
  1,600 px) with pdf.js and `@napi-rs/canvas`. The smallest installed
  vision model then transcribes it, one page per call through the engine
  scheduler, with a fixed prompt: transcribe exactly, tables as
  Markdown, equations as LaTeX.
- Readings are cached in SQLite (`ocr_pages`) by the file's SHA-256, so
  a document is read once and reused by chat, search and the task tools.
- A chat attachment reads up to 60 scanned pages, streaming progress, and
  can be stopped. Folder indexing reads up to 40 per run and reports the
  rest, so the next run continues.
- OCR output is marked `[page N · scanned, read by OCR]`, and the
  composer asks you to check numbers and names, because a vision
  model's reading can be wrong.
- If no vision model is installed, scans are reported, and the app
  suggests the catalog's Qwen 3 VL 8B.
- Text order follows the PDF's content stream. Multi-column layouts can
  interleave lines, and tables come out as plain text.
- `pdfjs-dist` adds about 37 MB to `node_modules`, plus a prebuilt
  `@napi-rs/canvas` binary used to render pages for OCR. Neither runs an
  install script.

## Update 2026-12-18: tables and dedicated OCR models

- Text extraction loses a table's columns: an empty cell disappears and the values after it shift. Pages that seem to hold a table are found from the positions of their text, and the composer offers to read those from the page image. It isn't automatic, because it takes time and image readings can get digits wrong.
- The reading is added below the page's own text. Any number in it that the text layer doesn't have is marked `(?)`.
- A model made for reading pages (GLM-OCR) is preferred over a smaller general one, and gets its own short prompts.
