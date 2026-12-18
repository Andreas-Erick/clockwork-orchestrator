/**
 * Named llama.cpp `llama-server` launch presets (research 2.6, 2.7, 4.4). Every flag is one the official
 * server README documents (ggml-org/llama.cpp tools/server/README.md, checked 2026-12-11):
 * - `--spec-type ngram-mod`: draft-free speculative decoding (no second model, no extra VRAM). The old
 *   `--draft-max/--draft-min` flags are removed upstream and must not be sent.
 * - `--spec-type draft-mtp`: drafts with the model's own multi-token head (checked 2026-12-18).
 * - `--reranking`: serves `/v1/rerank`. A bidirectional reranker must fit query + document in `--ubatch-size`
 *   (default 512), so the preset raises it to fit a whole RAG chunk.
 * - `-np N` + `--kv-unified`: N parallel slots sharing one KV buffer.
 * - `--slot-save-path DIR`: enables `POST /slots/{id}?action=save|restore` (prompt-cache save/restore).
 * Pure data and string building only, so the server (launch) and the web UI (copyable command) share it.
 */

export const LLAMACPP_PRESET_IDS = ["standard", "fastEdits", "draftHead", "reranker", "parallel"] as const;
export type LlamaCppPresetId = (typeof LLAMACPP_PRESET_IDS)[number];

export interface LlamaCppPreset {
  readonly id: LlamaCppPresetId;
  readonly label: string;
  /** Plain-language explanation for the engines sheet. */
  readonly description: string;
}

export const LLAMACPP_PRESETS: readonly LlamaCppPreset[] = [
  { id: "standard", label: "Standard", description: "One chat at a time, no extras. The safe default." },
  {
    id: "fastEdits",
    label: "Fast edits",
    description: "Writes faster when the answer repeats text it has already seen, like code edits. Uses no extra graphics memory.",
  },
  {
    id: "draftHead",
    label: "Built-in draft (MTP)",
    description: "Writes faster with models that include a draft head, such as Qwen 3.8 27B. Other models won't start with it. Ollama does this by itself.",
  },
  {
    id: "reranker",
    label: "Reranker",
    description: "For a small reranker model (for example Qwen3-Reranker-0.6B). File search then sorts results by real relevance before answering.",
  },
  {
    id: "parallel",
    label: "Parallel benches",
    description: "Lets several helpers work at once. They share the model's memory, so each gets a smaller share of it.",
  },
];

/** Big enough for a query plus one ~55-line RAG chunk; README default is 512, which truncates them. */
export const RERANKER_UBATCH = 2048;
export const DEFAULT_PARALLEL_SLOTS = 4;

export interface LlamaServerArgsOptions {
  readonly preset: LlamaCppPresetId;
  /** Path to the .gguf model file. */
  readonly model: string;
  /** The app looks for llama.cpp on 8080; newer builds default to 9931, so the port is always passed. */
  readonly port?: number;
  /** Slot count for the "parallel" preset (2–16). */
  readonly parallel?: number;
  /** Directory for prompt-cache slot files; enables save/restore with any preset. */
  readonly slotSavePath?: string;
}

/** The exact argv (without the executable) for `llama-server`. Always binds loopback only. */
export function buildLlamaServerArgs(opts: LlamaServerArgsOptions): string[] {
  const args = ["-m", opts.model, "--host", "127.0.0.1", "--port", String(opts.port ?? 8080)];
  switch (opts.preset) {
    case "standard":
      break;
    case "fastEdits":
      args.push("--spec-type", "ngram-mod");
      break;
    case "draftHead":
      args.push("--spec-type", "draft-mtp");
      break;
    case "reranker":
      args.push("--reranking", "--ubatch-size", String(RERANKER_UBATCH));
      break;
    case "parallel": {
      const n = Math.min(16, Math.max(2, Math.round(opts.parallel ?? DEFAULT_PARALLEL_SLOTS)));
      args.push("-np", String(n), "--kv-unified");
      break;
    }
  }
  if (opts.slotSavePath) args.push("--slot-save-path", opts.slotSavePath);
  return args;
}

/** A copyable command line (Windows-friendly quoting of arguments with spaces). */
export function formatLlamaServerCommand(exe: string, args: readonly string[]): string {
  const q = (a: string) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
  return [exe, ...args].map(q).join(" ");
}
