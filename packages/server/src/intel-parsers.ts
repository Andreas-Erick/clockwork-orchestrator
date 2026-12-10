/**
 * Pure parsers for AI Radar sources (Atom/RSS, Aider leaderboard YAML, Hugging Face JSON, Hacker News JSON).
 * No I/O: the service in intel-radar.ts fetches text and hands it here, which keeps these unit-testable.
 */
import type { IntelNewsCategory, IntelNewsItem, IntelSourceBadge, IntelSourceTier, IntelTaskCategory, LeaderboardEntry } from "@co/core";

export const VERIFIED_HF_ORGS = new Set([
  "qwen",
  "google",
  "meta-llama",
  "deepseek-ai",
  "mistralai",
  "microsoft",
  "allenai",
  "coherelabs",
  "huggingfacetb",
  "nvidia",
  "baai",
  "thudm",
  "zai-org",
  "moonshotai",
  "unsloth",
  "bartowski",
  "ggml-org",
  "alibaba-nlp",
  "snowflake",
  "nomic-ai",
  "jinaai",
]);


/** Third-party timestamps are untrusted: an unparseable value becomes "now" instead of an Invalid Date downstream. */
export function toIsoOrNow(value: unknown): string {
  const t = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString();
}

export function decodeXmlEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#x2F;/gi, "/")
    .replace(/&amp;/g, "&");
}

export function stripHtmlToText(raw: string, maxLen = 240): string {
  const decoded = decodeXmlEntities(raw);
  const stripped = decoded
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const plain = decodeXmlEntities(stripped)
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= maxLen) return plain;
  return `${plain.slice(0, maxLen - 1).trimEnd()}…`;
}

export function isSafeHttpsOrTestUrl(rawUrl: string, allowLoopback: boolean): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === "https:") return true;
    if (allowLoopback && u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function inferMatchedTasks(text: string): IntelTaskCategory[] {
  const lower = text.toLowerCase();
  const matched = new Set<IntelTaskCategory>();

  if (/\b(code|coder|coding|swe|programming|aider|livecodebench|refactor|rust|typescript|python|compiler|devstral|codestral)\b/.test(lower)) {
    matched.add("coding");
  }
  if (/\b(reason|reasoning|math|aime|gpqa|stem|theorem|proof|thinking|r1|cot|test-time)\b/.test(lower)) {
    matched.add("reasoning");
  }
  if (/\b(tool|function[- ]call|mcp|agent|agentic|bfcl|json schema)\b/.test(lower)) {
    matched.add("tool_use");
  }
  if (/\b(rag|retrieval|long[- ]context|kv[- ]?cache|q[48]_0\s*kv|flash[- ]?attention|context window|ruler|chunk|rerank)\b/.test(lower)) {
    matched.add("rag_long_ctx");
  }
  if (/\b(0\.5b|0\.6b|1b|1\.5b|2b|3b|4b|7b|8b|9b|slm|small language model|edge|mobile|low[- ]vram|on-device)\b/.test(lower)) {
    matched.add("fast_slm");
  }
  if (/\b(vision|vl|vlm|multimodal|ocr|image|document|screenshot|mmmu|docvqa)\b/.test(lower)) {
    matched.add("vision");
  }
  if (/\b(embed|embedding|bge|mteb|vector|dense retrieval|feature-extraction)\b/.test(lower)) {
    matched.add("embeddings");
  }
  matched.add("overall");
  return [...matched];
}

export function extractTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = re.exec(block);
  return m?.[1] ? m[1].trim() : null;
}

/** Parses Atom (<entry>) and RSS 2.0 (<item>) feeds without external XML libraries. */
export function parseAtomOrRssFeed(
  xml: string,
  meta: {
    sourceId: string;
    sourceName: string;
    sourceTier: IntelSourceTier;
    category: IntelNewsCategory;
    maxItems?: number;
    allowLoopback?: boolean;
  },
): IntelNewsItem[] {
  const items: IntelNewsItem[] = [];
  const allowLoopback = meta.allowLoopback ?? false;
  const maxItems = meta.maxItems ?? 6;

  const entryBlocks = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map((m) => m[1]!);
  const rssBlocks = entryBlocks.length > 0 ? [] : [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => m[1]!);
  const blocks = entryBlocks.length > 0 ? entryBlocks : rssBlocks;

  for (const block of blocks) {
    if (items.length >= maxItems) break;
    const rawTitle = extractTag(block, "title");
    if (!rawTitle) continue;
    const title = stripHtmlToText(rawTitle, 140);
    if (!title) continue;

    // Atom <link rel="alternate" href="..."/> or <link href="..."/> or RSS <link>...</link>
    const altHref =
      /<link\b[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i.exec(block)?.[1] ??
      /<link\b[^>]*href=["']([^"']+)["']/i.exec(block)?.[1] ??
      extractTag(block, "link") ??
      extractTag(block, "id");
    const url = altHref ? decodeXmlEntities(altHref.trim()) : "";
    if (!isSafeHttpsOrTestUrl(url, allowLoopback)) continue;

    const rawDate =
      extractTag(block, "published") ??
      extractTag(block, "updated") ??
      extractTag(block, "pubDate") ??
      new Date().toISOString();
    const parsedTime = Date.parse(rawDate);
    const publishedAt = Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date().toISOString();

    const rawSummary =
      extractTag(block, "summary") ??
      extractTag(block, "content") ??
      extractTag(block, "description") ??
      "";
    const summary = stripHtmlToText(rawSummary, 240) || `${meta.sourceName} update: ${title}`;

    items.push({
      id: `${meta.sourceId}-${items.length}-${Buffer.from(url).toString("base64url").slice(0, 14)}`,
      title,
      url,
      sourceName: meta.sourceName,
      sourceTier: meta.sourceTier,
      category: meta.category,
      publishedAt,
      summary,
      matchedTasks: inferMatchedTasks(`${title} ${summary}`),
    });
  }
  return items;
}

export const OPEN_WEIGHT_CREATORS: readonly { pattern: RegExp; creator: string }[] = [
  { pattern: /\bqwen/i, creator: "Alibaba Qwen" },
  { pattern: /\bdeepseek/i, creator: "DeepSeek" },
  { pattern: /\bgemma/i, creator: "Google DeepMind" },
  { pattern: /\bllama/i, creator: "Meta Llama" },
  { pattern: /\b(mistral|codestral|devstral|pixtral|ministral)/i, creator: "Mistral AI" },
  { pattern: /\bphi[- ]?[345]/i, creator: "Microsoft" },
  { pattern: /\b(command[- ]?r|aya)\b/i, creator: "Cohere Labs" },
  { pattern: /\b(glm|chatglm|THUDM)/i, creator: "Zhipu GLM" },
  { pattern: /\b(kimi|moonshot)/i, creator: "Moonshot Kimi" },
  { pattern: /\b(olmo|tulu)/i, creator: "AllenAI" },
  { pattern: /\bsmollm/i, creator: "Hugging Face" },
  { pattern: /\bnemotron/i, creator: "NVIDIA" },
  { pattern: /\bbge[- ]/i, creator: "BAAI" },
];

export function detectOpenWeightCreator(modelName: string): { openWeight: boolean; creator: string } {
  for (const c of OPEN_WEIGHT_CREATORS) {
    if (c.pattern.test(modelName)) return { openWeight: true, creator: c.creator };
  }
  // Anything not recognised as an open-weight family is a closed, API-only reference point on the leaderboard.
  return { openWeight: false, creator: "Closed / API" };
}

/** Parses Aider's machine-readable polyglot_leaderboard.yml without external YAML dependencies. */
export function parseAiderLeaderboardYaml(yaml: string): LeaderboardEntry[] {
  const entries: { model: string; passRate: number; wellFormed?: number; editFormat?: string; date?: string }[] = [];
  const blocks = yaml.split(/\r?\n-\s+/).slice(1);

  for (const rawBlock of blocks) {
    const block = `- ${rawBlock}`;
    const model = /^\s*(?:-\s*)?model:\s*["']?([^"'\r\n]+)["']?/m.exec(block)?.[1]?.trim();
    const passStr =
      /^\s*pass_rate_2:\s*([0-9.]+)/m.exec(block)?.[1] ??
      /^\s*pass_rate_1:\s*([0-9.]+)/m.exec(block)?.[1];
    if (!model || !passStr) continue;
    const passRate = Number(passStr);
    if (!Number.isFinite(passRate)) continue;

    const wfStr = /^\s*percent_cases_well_formed:\s*([0-9.]+)/m.exec(block)?.[1];
    const editFormat = /^\s*edit_format:\s*["']?([^"'\r\n]+)["']?/m.exec(block)?.[1]?.trim();
    const date = /^\s*date:\s*["']?([0-9]{4}-[0-9]{2}-[0-9]{2})["']?/m.exec(block)?.[1];
    entries.push({
      model,
      passRate,
      ...(wfStr !== undefined ? { wellFormed: Number(wfStr) } : {}),
      ...(editFormat ? { editFormat } : {}),
      ...(date ? { date } : {}),
    });
  }

  entries.sort((a, b) => b.passRate - a.passRate);

  // Surface top open-weight coding checkpoints first, plus top 2 cloud reference ceilings
  const openOnes = entries.filter((e) => detectOpenWeightCreator(e.model).openWeight).slice(0, 8);
  const cloudRefs = entries.filter((e) => !detectOpenWeightCreator(e.model).openWeight).slice(0, 2);
  const combined = [...openOnes, ...cloudRefs].sort((a, b) => b.passRate - a.passRate);

  return combined.map((e) => {
    const info = detectOpenWeightCreator(e.model);
    return {
      model: e.model,
      creator: info.creator,
      benchmark: "Aider Polyglot Coding",
      score: `${e.passRate.toFixed(1)}%`,
      ...(e.editFormat ? { secondaryMetric: `format: ${e.editFormat}${e.wellFormed !== undefined ? ` · ${e.wellFormed.toFixed(0)}% well-formed` : ""}` } : {}),
      ...(e.date ? { date: e.date } : {}),
      url: "https://aider.chat/docs/leaderboards/",
      openWeight: info.openWeight,
    };
  });
}

export function estimateModelVramGbFromName(name: string): number | null {
  const m = /(?:^|[-_/:\s])([0-9]+(?:\.[0-9]+)?)\s*[bB](?:$|[-_/:\s])/i.exec(name);
  if (!m?.[1]) return null;
  const paramsB = Number(m[1]);
  if (!Number.isFinite(paramsB) || paramsB <= 0 || paramsB > 1000) return null;
  // ~0.68 GB per billion params at Q4_K_M + q8_0 KV + runtime overhead
  return Math.round((paramsB * 0.68 + 1.1) * 10) / 10;
}

export function inferOllamaTagFromModelId(repoId: string): string | null {
  const lower = repoId.toLowerCase();
  const sizeMatch = /([0-9]+(?:\.[0-9]+)?)b/.exec(lower)?.[1];
  if (lower.includes("qwen3-embedding") && sizeMatch) return `qwen3-embedding:${sizeMatch}b`;
  if (lower.includes("bge-m3")) return "bge-m3";
  if (lower.includes("devstral")) return sizeMatch ? `devstral:${sizeMatch}b` : "devstral";
  if (lower.includes("qwen3.5") && sizeMatch) return `qwen3.5:${sizeMatch}b`;
  if (lower.includes("qwen3") && lower.includes("a3b")) return "qwen3:30b-a3b";
  if (lower.includes("qwen3") && sizeMatch) return `qwen3:${sizeMatch}b`;
  if (lower.includes("gemma-4") || lower.includes("gemma4")) return sizeMatch ? `gemma4:${sizeMatch}b` : "gemma4";
  if (lower.includes("gemma-3") || lower.includes("gemma3")) return sizeMatch ? `gemma3:${sizeMatch}b` : "gemma3";
  if (lower.includes("deepseek-r1") && sizeMatch) return `deepseek-r1:${sizeMatch}b`;
  if (lower.includes("phi-4-reasoning")) return "phi4-reasoning:14b";
  if (lower.includes("phi-4")) return "phi4:14b";
  return null;
}

export interface HfModelEntry {
  readonly repoId: string;
  readonly org: string;
  readonly likes: number;
  readonly downloads: number;
  readonly createdAt: string;
  readonly pipelineTag: string;
  readonly tags: readonly string[];
  readonly license: string;
}

export function parseHfModelsJson(rawJson: string): HfModelEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: HfModelEntry[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const repoId = typeof rec["id"] === "string" ? rec["id"] : typeof rec["modelId"] === "string" ? rec["modelId"] : "";
    if (!repoId.includes("/")) continue;
    const org = repoId.split("/")[0]!.toLowerCase();
    if (!VERIFIED_HF_ORGS.has(org)) continue;

    const tags = Array.isArray(rec["tags"]) ? rec["tags"].filter((t): t is string => typeof t === "string") : [];
    const licenseTag = tags.find((t) => t.startsWith("license:"))?.slice("license:".length) ?? "Open-Weight";
    const likes = typeof rec["likes"] === "number" ? rec["likes"] : 0;
    const downloads = typeof rec["downloads"] === "number" ? rec["downloads"] : 0;
    const createdAt = typeof rec["createdAt"] === "string" ? rec["createdAt"] : new Date().toISOString();
    const pipelineTag = typeof rec["pipeline_tag"] === "string" ? rec["pipeline_tag"] : "";

    out.push({ repoId, org, likes, downloads, createdAt, pipelineTag, tags, license: licenseTag });
  }
  return out;
}

export function parseHfDailyPapersJson(rawJson: string): IntelNewsItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const candidates: { item: IntelNewsItem; upvotes: number }[] = [];

  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const paper = (rec["paper"] && typeof rec["paper"] === "object" ? rec["paper"] : rec) as Record<string, unknown>;
    const id = typeof paper["id"] === "string" ? paper["id"] : "";
    const rawTitle = typeof rec["title"] === "string" ? rec["title"] : typeof paper["title"] === "string" ? paper["title"] : "";
    const rawSummary = typeof paper["summary"] === "string" ? paper["summary"] : "";
    if (!id || !rawTitle) continue;

    const combined = `${rawTitle} ${rawSummary}`;
    // Filter for papers relevant to language models, local inference, quantization, reasoning, coding, RAG, or agents
    if (!/\b(llm|language model|quantiz|reasoning|agent|code|rag|retrieval|attention|kv[- ]cache|moe|distill|vision-language|vlm|benchmark|embedding)\b/i.test(combined)) {
      continue;
    }

    const upvotes = typeof paper["upvotes"] === "number" ? paper["upvotes"] : 0;
    const publishedAt = toIsoOrNow(paper["publishedAt"]);
    const title = stripHtmlToText(rawTitle, 145);
    const summary = stripHtmlToText(rawSummary, 240);

    candidates.push({
      upvotes,
      item: {
        id: `hf-paper-${id}`,
        title,
        url: `https://huggingface.co/papers/${encodeURIComponent(id)}`,
        sourceName: "Hugging Face Daily Papers",
        sourceTier: "research_primary",
        category: "research",
        publishedAt,
        summary,
        matchedTasks: inferMatchedTasks(combined),
        ...(upvotes > 0 ? { metrics: `${upvotes} researcher upvotes` } : {}),
      },
    });
  }

  candidates.sort((a, b) => b.upvotes - a.upvotes);
  return candidates.slice(0, 6).map((c) => c.item);
}

export function parseHnAlgoliaJson(rawJson: string, allowLoopback: boolean): IntelNewsItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object") return [];
  const hits = (parsed as Record<string, unknown>)["hits"];
  if (!Array.isArray(hits)) return [];

  const items: IntelNewsItem[] = [];
  for (const h of hits) {
    if (items.length >= 5) break;
    if (!h || typeof h !== "object") continue;
    const rec = h as Record<string, unknown>;
    const title = typeof rec["title"] === "string" ? stripHtmlToText(rec["title"], 140) : "";
    const url = typeof rec["url"] === "string" ? rec["url"] : "";
    if (!title || !isSafeHttpsOrTestUrl(url, allowLoopback)) continue;

    const points = typeof rec["points"] === "number" ? rec["points"] : 0;
    const createdAt = toIsoOrNow(rec["created_at"]);
    items.push({
      id: `hn-${typeof rec["objectID"] === "string" ? rec["objectID"] : items.length}`,
      title,
      url,
      sourceName: "HN High-Signal Primary Links",
      sourceTier: "verified_benchmark",
      category: /\b(benchmark|leaderboard|eval|arena)\b/i.test(title) ? "benchmark" : "model_release",
      publishedAt: createdAt,
      summary: `High-signal engineering announcement (${points} pts) linking to ${new URL(url).hostname}.`,
      matchedTasks: inferMatchedTasks(title),
      ...(points > 0 ? { metrics: `${points} pts` } : {}),
    });
  }
  return items;
}

