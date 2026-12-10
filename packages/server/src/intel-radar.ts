import type { DatabaseSync } from "node:sqlite";
import {
  IntelRadarReport,
  type IntelNewsCategory,
  type IntelNewsItem,
  type IntelSourceBadge,
  type IntelSourceTier,
  type IntelTaskCategory,
  type LeaderboardEntry,
  type ScanIntelBody,
  type TaskModelRecommendation,
} from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";

import { VERIFIED_BASELINE_LEADERS } from "./intel-baseline.ts";
import {
  decodeXmlEntities,
  estimateModelVramGbFromName,
  inferMatchedTasks,
  parseAiderLeaderboardYaml,
  parseAtomOrRssFeed,
  parseHfDailyPapersJson,
  parseHfModelsJson,
  parseHnAlgoliaJson,
  stripHtmlToText,
  inferOllamaTagFromModelId,
  type HfModelEntry,
} from "./intel-parsers.ts";

// Parsers are re-exported so existing imports of intel-radar.ts keep working.
export { decodeXmlEntities, estimateModelVramGbFromName, inferMatchedTasks, parseAiderLeaderboardYaml, parseAtomOrRssFeed, stripHtmlToText };

const TRUSTED_PROD_HOSTS = new Set([
  "github.com",
  "api.github.com",
  "raw.githubusercontent.com",
  "huggingface.co",
  "export.arxiv.org",
  "hn.algolia.com",
]);


const MAX_RESPONSE_BYTES = 1_500_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 3;

export interface IntelFeedEndpoints {
  readonly llamaCppReleasesAtom: string;
  readonly ollamaReleasesAtom: string;
  readonly vllmReleasesAtom: string;
  readonly aiderLeaderboardYaml: string;
  readonly hfTrendingModelsJson: string;
  readonly hfDailyPapersJson: string;
  readonly hfBlogRss: string;
  readonly arxivApiBase: string;
  readonly hnAlgoliaBase: string;
  /** Base URL for custom task model searches on HF. */
  readonly hfSearchModelsBase: string;
}

export const DEFAULT_INTEL_ENDPOINTS: IntelFeedEndpoints = {
  llamaCppReleasesAtom: "https://github.com/ggml-org/llama.cpp/releases.atom",
  ollamaReleasesAtom: "https://github.com/ollama/ollama/releases.atom",
  vllmReleasesAtom: "https://github.com/vllm-project/vllm/releases.atom",
  aiderLeaderboardYaml: "https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml",
  hfTrendingModelsJson: "https://huggingface.co/api/models?sort=trendingScore&limit=35",
  hfDailyPapersJson: "https://huggingface.co/api/daily_papers?limit=25",
  hfBlogRss: "https://huggingface.co/blog/feed.xml",
  arxivApiBase: "https://export.arxiv.org/api/query",
  hnAlgoliaBase: "https://hn.algolia.com/api/v1/search_by_date",
  hfSearchModelsBase: "https://huggingface.co/api/models",
};



function assertAllowedEndpoint(rawUrl: string, allowLoopback: boolean): URL {
  const u = new URL(rawUrl);
  if (allowLoopback && u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) {
    return u;
  }
  if (u.protocol !== "https:" || !TRUSTED_PROD_HOSTS.has(u.hostname.toLowerCase())) {
    throw new Error(`Blocked untrusted intelligence host: ${u.hostname}`);
  }
  return u;
}

export async function fetchTextSafe(rawUrl: string, allowLoopback: boolean, parentSignal?: AbortSignal): Promise<string> {
  assertAllowedEndpoint(rawUrl, allowLoopback);
  const timeoutSig = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeoutSig]) : timeoutSig;
  // Follow redirects by hand so every hop is checked against the allowlist before it is requested ([SEC-09]).
  let url = rawUrl;
  let res: Response;
  for (let hop = 0; ; hop++) {
    res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal,
      headers: {
        Accept: "application/json, application/atom+xml, application/rss+xml, application/xml, text/plain, */*",
        "User-Agent": "ClockworkOrchestrator-IntelRadar/0.2 (+local-first-app)",
      },
    });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) break;
    await res.body?.cancel().catch(() => undefined);
    if (hop >= MAX_REDIRECTS) throw new Error(`Too many redirects from ${new URL(rawUrl).hostname}`);
    url = assertAllowedEndpoint(new URL(location, url).toString(), allowLoopback).toString();
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  if (!res.body) return await res.text();

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      break;
    }
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}


function buildRecommendations(input: {
  task: IntelTaskCategory;
  customQuery: string | null;
  detectedVramGb: number | null;
  hfModels: readonly HfModelEntry[];
  leaderboard: readonly LeaderboardEntry[];
}): TaskModelRecommendation[] {
  const { task, customQuery, detectedVramGb, hfModels, leaderboard } = input;
  const vramCeiling = detectedVramGb ?? 24;
  const queryTerms = customQuery
    ? customQuery
        .toLowerCase()
        .split(/[^a-z0-9.+#]+/)
        .filter((t) => t.length >= 2)
    : [];

  // 1. Score & select verified baseline leaders for this task + customQuery
  const scoredBaseline = VERIFIED_BASELINE_LEADERS.map((b) => {
    let score = 0;
    const taskIndex = b.tasks.indexOf(task);
    if (taskIndex === 0) score += 50;
    else if (taskIndex > 0) score += 32;
    else if (task === "overall") score += 15;

    for (const term of queryTerms) {
      if (
        b.modelName.toLowerCase().includes(term) ||
        b.whyBestForTask.toLowerCase().includes(term) ||
        b.keywords.some((k) => k.includes(term))
      ) {
        score += 25;
      }
    }
    const fits = b.vramRequiredGb <= vramCeiling;
    if (fits && b.vramRequiredGb <= 40) score += 12;
    return { b, score, fits };
  })
    .filter((x) => x.score >= 20)
    .sort((a, b) => b.score - a.score);

  const recs: TaskModelRecommendation[] = [];
  for (const { b, fits } of scoredBaseline.slice(0, 4)) {
    recs.push({
      id: b.id,
      rank: recs.length + 1,
      modelName: b.modelName,
      creator: b.creator,
      ollamaTag: b.ollamaTag,
      url: b.url,
      task,
      tier: b.vramRequiredGb > 48 ? "heavy_reference" : "fits_your_gpu",
      vramRequiredGb: b.vramRequiredGb,
      fitsDetectedGpu: fits,
      benchmarkSummary: b.benchmarkSummary,
      whyBestForTask: b.whyBestForTask,
      license: b.license,
      updatedAt: b.updatedAt,
      isLiveDiscovered: false,
    });
  }

  // 2. Inject Live Breakout Challengers discovered from Hugging Face Verified Labs
  const liveCandidates = hfModels
    .map((m) => {
      const text = `${m.repoId} ${m.pipelineTag} ${m.tags.join(" ")}`;
      const matched = inferMatchedTasks(text);
      let relevance = matched.includes(task) ? 30 : 0;
      if (task === "vision" && m.pipelineTag.includes("image-text")) relevance += 35;
      if (task === "embeddings" && m.pipelineTag === "feature-extraction") relevance += 40;
      for (const term of queryTerms) {
        if (text.toLowerCase().includes(term)) relevance += 30;
      }
      return { m, relevance };
    })
    .filter((x) => x.relevance > 0)
    .sort((a, b) => b.relevance - a.relevance || b.m.likes - a.m.likes);

  for (const { m } of liveCandidates.slice(0, 3)) {
    if (recs.some((r) => r.url.toLowerCase().endsWith(m.repoId.toLowerCase()))) continue;
    const estVram = estimateModelVramGbFromName(m.repoId);
    const fits = estVram === null ? true : estVram <= vramCeiling;
    recs.push({
      id: `live-hf-${m.repoId.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
      rank: recs.length + 1,
      modelName: m.repoId,
      creator: m.org,
      ollamaTag: inferOllamaTagFromModelId(m.repoId),
      url: `https://huggingface.co/${m.repoId}`,
      task,
      tier: "live_challenger",
      vramRequiredGb: estVram,
      fitsDetectedGpu: fits,
      benchmarkSummary: `Trending on Hugging Face Verified Labs (${m.likes.toLocaleString("en-US")} likes · ${m.downloads.toLocaleString("en-US")} downloads)`,
      whyBestForTask: `Live verified-lab release${m.pipelineTag ? ` (${m.pipelineTag})` : ""} gaining active community adoption for ${customQuery ?? task.replaceAll("_", " ")}.`,
      license: m.license,
      updatedAt: m.createdAt.slice(0, 10),
      isLiveDiscovered: true,
    });
  }

  // 3. For Coding / Overall, enrich with top live open-weight entry from Aider Polyglot Leaderboard if new
  if ((task === "coding" || task === "overall") && leaderboard.length > 0) {
    const topOpen = leaderboard.find((l) => l.openWeight);
    if (topOpen && !recs.some((r) => r.modelName.toLowerCase().includes(topOpen.model.toLowerCase().slice(0, 8)))) {
      const estVram = estimateModelVramGbFromName(topOpen.model);
      recs.push({
        id: `live-aider-${topOpen.model.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        rank: recs.length + 1,
        modelName: topOpen.model,
        creator: topOpen.creator,
        ollamaTag: inferOllamaTagFromModelId(topOpen.model),
        url: topOpen.url,
        task,
        tier: "live_challenger",
        vramRequiredGb: estVram,
        fitsDetectedGpu: estVram !== null ? estVram <= vramCeiling : false,
        benchmarkSummary: `Aider Polyglot Coding Pass Rate: ${topOpen.score}${topOpen.secondaryMetric ? ` (${topOpen.secondaryMetric})` : ""}`,
        whyBestForTask: "Top empirical open-weight model currently recorded on Aider's multi-language code editing benchmark.",
        license: "Open-Weight",
        updatedAt: topOpen.date ?? new Date().toISOString().slice(0, 10),
        isLiveDiscovered: true,
      });
    }
  }

  return recs.map((r, idx) => ({ ...r, rank: idx + 1 }));
}

export interface IntelRadarService {
  getLatest(task?: IntelTaskCategory): IntelRadarReport | null;
  scan(body: ScanIntelBody, signal?: AbortSignal): Promise<IntelRadarReport>;
}

export function createIntelRadarService(deps: {
  readonly db: DatabaseSync;
  readonly engines: EnginesService;
  readonly log: Logger;
  readonly endpoints?: Partial<IntelFeedEndpoints> | undefined;
}): IntelRadarService {
  const endpoints: IntelFeedEndpoints = { ...DEFAULT_INTEL_ENDPOINTS, ...(deps.endpoints ?? {}) };
  const allowLoopback = deps.endpoints !== undefined;

  function cacheKeyFor(task: IntelTaskCategory, customQuery: string | null): string {
    return `${task}::${(customQuery ?? "").toLowerCase()}`;
  }

  function saveSnapshot(report: IntelRadarReport): void {
    const key = cacheKeyFor(report.task, report.customQuery);
    deps.db
      .prepare(
        `INSERT INTO intel_snapshots (cache_key, task, custom_query, report_json, scanned_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(cache_key) DO UPDATE SET
           report_json = excluded.report_json,
           scanned_at = excluded.scanned_at`,
      )
      .run(key, report.task, report.customQuery, JSON.stringify(report), report.scannedAt);
  }

  function getLatest(task?: IntelTaskCategory): IntelRadarReport | null {
    const row = task
      ? (deps.db
          .prepare("SELECT report_json FROM intel_snapshots WHERE task = ? ORDER BY scanned_at DESC LIMIT 1")
          .get(task) as { report_json: string } | undefined)
      : (deps.db
          .prepare("SELECT report_json FROM intel_snapshots ORDER BY scanned_at DESC LIMIT 1")
          .get() as { report_json: string } | undefined);
    if (!row) return null;
    const parsed = IntelRadarReport.safeParse(JSON.parse(row.report_json));
    return parsed.success ? parsed.data : null;
  }

  async function scan(body: ScanIntelBody, signal?: AbortSignal): Promise<IntelRadarReport> {
    const task = body.task;
    const customQuery = body.customQuery && body.customQuery.trim().length > 0 ? body.customQuery.trim() : null;

    const engineStatus = await deps.engines.status(signal ?? AbortSignal.timeout(3_000)).catch(() => null);
    const detectedVramGb =
      body.vramGb ??
      (engineStatus?.gpu?.totalMb ? Math.round((engineStatus.gpu.totalMb / 1024) * 10) / 10 : null);

    const sources: IntelSourceBadge[] = [];
    const developments: IntelNewsItem[] = [];
    let leaderboard: LeaderboardEntry[] = [];
    const hfModels: HfModelEntry[] = [];

    const arxivTopic = customQuery
      ? encodeURIComponent(`all:"${customQuery}" AND (cat:cs.CL OR cat:cs.AI OR cat:cs.LG)`)
      : encodeURIComponent(`(ti:quantization OR ti:"small language model" OR ti:reasoning OR ti:RAG OR ti:benchmark) AND (cat:cs.CL OR cat:cs.AI)`);
    const arxivUrl = `${endpoints.arxivApiBase}${endpoints.arxivApiBase.includes("?") ? "&" : "?"}search_query=${arxivTopic}&sortBy=submittedDate&sortOrder=descending&max_results=6`;

    const hnQuery = encodeURIComponent(customQuery ? `${customQuery} LLM` : "llama.cpp OR ollama OR Qwen OR Gemma OR GGUF");
    const hnUrl = `${endpoints.hnAlgoliaBase}${endpoints.hnAlgoliaBase.includes("?") ? "&" : "?"}query=${hnQuery}&tags=story&numericFilters=points>60&hitsPerPage=8`;

    const hfCustomUrl = customQuery
      ? `${endpoints.hfSearchModelsBase}${endpoints.hfSearchModelsBase.includes("?") ? "&" : "?"}search=${encodeURIComponent(customQuery)}&sort=likes&limit=20`
      : null;

    type Job = {
      id: string;
      label: string;
      url: string;
      tier: IntelSourceTier;
      run: () => Promise<number>;
    };

    const jobs: Job[] = [
      {
        id: "llamacpp",
        label: "llama.cpp Official Releases",
        url: "https://github.com/ggml-org/llama.cpp/releases",
        tier: "official_release",
        run: async () => {
          const xml = await fetchTextSafe(endpoints.llamaCppReleasesAtom, allowLoopback, signal);
          const items = parseAtomOrRssFeed(xml, {
            sourceId: "llamacpp",
            sourceName: "llama.cpp Releases",
            sourceTier: "official_release",
            category: "engine",
            maxItems: 4,
            allowLoopback,
          });
          developments.push(...items);
          return items.length;
        },
      },
      {
        id: "ollama",
        label: "Ollama Official Releases",
        url: "https://github.com/ollama/ollama/releases",
        tier: "official_release",
        run: async () => {
          const xml = await fetchTextSafe(endpoints.ollamaReleasesAtom, allowLoopback, signal);
          const items = parseAtomOrRssFeed(xml, {
            sourceId: "ollama",
            sourceName: "Ollama Releases",
            sourceTier: "official_release",
            category: "engine",
            maxItems: 4,
            allowLoopback,
          });
          developments.push(...items);
          return items.length;
        },
      },
      {
        id: "vllm",
        label: "vLLM Official Releases",
        url: "https://github.com/vllm-project/vllm/releases",
        tier: "official_release",
        run: async () => {
          const xml = await fetchTextSafe(endpoints.vllmReleasesAtom, allowLoopback, signal);
          const items = parseAtomOrRssFeed(xml, {
            sourceId: "vllm",
            sourceName: "vLLM Releases",
            sourceTier: "official_release",
            category: "engine",
            maxItems: 3,
            allowLoopback,
          });
          developments.push(...items);
          return items.length;
        },
      },
      {
        id: "aider",
        label: "Aider Polyglot Coding Leaderboard",
        url: "https://aider.chat/docs/leaderboards/",
        tier: "verified_benchmark",
        run: async () => {
          const yaml = await fetchTextSafe(endpoints.aiderLeaderboardYaml, allowLoopback, signal);
          leaderboard = parseAiderLeaderboardYaml(yaml);
          return leaderboard.length;
        },
      },
      {
        id: "hf-models",
        label: "Hugging Face Verified Open-Weight Labs",
        url: "https://huggingface.co/models",
        tier: "lab_registry",
        run: async () => {
          const raw = await fetchTextSafe(endpoints.hfTrendingModelsJson, allowLoopback, signal);
          const models = parseHfModelsJson(raw);
          hfModels.push(...models);
          if (hfCustomUrl) {
            const customRaw = await fetchTextSafe(hfCustomUrl, allowLoopback, signal).catch(() => "[]");
            for (const cm of parseHfModelsJson(customRaw)) {
              if (!hfModels.some((x) => x.repoId === cm.repoId)) hfModels.push(cm);
            }
          }
          // Also surface top 4 newly trending verified-lab checkpoints in the news stream
          for (const m of models.slice(0, 4)) {
            developments.push({
              id: `hf-model-${m.repoId.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
              title: `Verified Lab Checkpoint Trending: ${m.repoId}`,
              url: `https://huggingface.co/${m.repoId}`,
              sourceName: "Hugging Face Verified Labs",
              sourceTier: "lab_registry",
              category: "model_release",
              publishedAt: Number.isFinite(Date.parse(m.createdAt)) ? new Date(m.createdAt).toISOString() : new Date().toISOString(),
              summary: `Trending open-weight release by ${m.org}${m.pipelineTag ? ` (${m.pipelineTag})` : ""} · License: ${m.license}.`,
              matchedTasks: inferMatchedTasks(`${m.repoId} ${m.pipelineTag} ${m.tags.join(" ")}`),
              metrics: `${m.likes.toLocaleString("en-US")} likes`,
            });
          }
          return hfModels.length;
        },
      },
      {
        id: "hf-papers",
        label: "Hugging Face Daily Papers",
        url: "https://huggingface.co/papers",
        tier: "research_primary",
        run: async () => {
          const raw = await fetchTextSafe(endpoints.hfDailyPapersJson, allowLoopback, signal);
          const items = parseHfDailyPapersJson(raw);
          developments.push(...items);
          return items.length;
        },
      },
      {
        id: "hf-blog",
        label: "Hugging Face Engineering Blog",
        url: "https://huggingface.co/blog",
        tier: "lab_registry",
        run: async () => {
          const xml = await fetchTextSafe(endpoints.hfBlogRss, allowLoopback, signal);
          const items = parseAtomOrRssFeed(xml, {
            sourceId: "hfblog",
            sourceName: "Hugging Face Blog",
            sourceTier: "lab_registry",
            category: "model_release",
            maxItems: 4,
            allowLoopback,
          });
          developments.push(...items);
          return items.length;
        },
      },
      {
        id: "arxiv",
        label: "arXiv (cs.CL / cs.AI)",
        url: "https://arxiv.org/list/cs.CL/recent",
        tier: "research_primary",
        run: async () => {
          const xml = await fetchTextSafe(arxivUrl, allowLoopback, signal);
          const items = parseAtomOrRssFeed(xml, {
            sourceId: "arxiv",
            sourceName: "arXiv cs.CL / cs.AI",
            sourceTier: "research_primary",
            category: "research",
            maxItems: 5,
            allowLoopback,
          });
          developments.push(...items);
          return items.length;
        },
      },
      {
        id: "hn-primary",
        label: "HN High-Signal Engineering Links",
        url: "https://news.ycombinator.com",
        tier: "verified_benchmark",
        run: async () => {
          const raw = await fetchTextSafe(hnUrl, allowLoopback, signal);
          const items = parseHnAlgoliaJson(raw, allowLoopback);
          developments.push(...items);
          return items.length;
        },
      },
    ];

    await Promise.all(
      jobs.map(async (job) => {
        try {
          const count = await job.run();
          sources.push({
            id: job.id,
            label: job.label,
            url: job.url,
            tier: job.tier,
            status: "ok",
            itemCount: count,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // The whole error: Node's fetch rejects with "fetch failed" and keeps the real reason
          // (ENOTFOUND, ECONNRESET, certificate) in err.cause.
          deps.log.warn("intel_source_failed", { source: job.id, url: job.url, err });
          sources.push({
            id: job.id,
            label: job.label,
            url: job.url,
            tier: job.tier,
            status: "error",
            itemCount: 0,
            error: message,
          });
        }
      }),
    );

    // Deduplicate developments by URL and rank by task relevance + recency
    const seenUrls = new Set<string>();
    const queryLower = customQuery?.toLowerCase() ?? null;
    const uniqueDevelopments = developments
      .filter((d) => {
        if (seenUrls.has(d.url)) return false;
        seenUrls.add(d.url);
        return true;
      })
      .sort((a, b) => {
        const aQueryHit = queryLower && `${a.title} ${a.summary}`.toLowerCase().includes(queryLower) ? 1 : 0;
        const bQueryHit = queryLower && `${b.title} ${b.summary}`.toLowerCase().includes(queryLower) ? 1 : 0;
        if (aQueryHit !== bQueryHit) return bQueryHit - aQueryHit;

        if (task !== "overall") {
          const aTaskHit = a.matchedTasks.includes(task) ? 1 : 0;
          const bTaskHit = b.matchedTasks.includes(task) ? 1 : 0;
          if (aTaskHit !== bTaskHit) return bTaskHit - aTaskHit;
        }
        return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
      })
      .slice(0, 28);

    const recommendations = buildRecommendations({
      task,
      customQuery,
      detectedVramGb,
      hfModels,
      leaderboard,
    });

    const report: IntelRadarReport = IntelRadarReport.parse({
      scannedAt: new Date().toISOString(),
      task,
      customQuery,
      detectedVramGb,
      sources,
      recommendations,
      leaderboard,
      developments: uniqueDevelopments,
    });

    saveSnapshot(report);
    return report;
  }

  return { getLatest, scan };
}
