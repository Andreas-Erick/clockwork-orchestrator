import { describe, expect, it } from "vitest";
import type { IntelRadarReport } from "@co/core";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import {
  estimateModelVramGbFromName,
  fetchTextSafe,
  inferMatchedTasks,
  parseAiderLeaderboardYaml,
  parseAtomOrRssFeed,
} from "../src/intel-radar.ts";
import { stripHtmlToText } from "../src/intel-parsers.ts";
import { tagBlocks } from "../src/markup.ts";
import { bootApp, getJson, onCleanup, postJson } from "./harness.ts";

describe("Local AI Intelligence & Best-Model Radar (deterministic app-side research)", () => {
  it("parses Atom and RSS feeds, strips HTML/scripts, and blocks unsafe URLs", () => {
    const atomXml = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>b5120: FlashAttention q8_0 KV speedup on Blackwell</title>
          <link rel="alternate" href="https://github.com/ggml-org/llama.cpp/releases/tag/b5120"/>
          <updated>2026-12-09T18:00:00Z</updated>
          <content type="html">&lt;p&gt;28% faster prefill &lt;script&gt;alert(1)&lt;/script&gt; for Qwen &amp;amp; Gemma.&lt;/p&gt;</content>
        </entry>
        <entry>
          <title>Malicious link entry</title>
          <link rel="alternate" href="javascript:alert(1)"/>
          <updated>2026-12-09T18:00:00Z</updated>
          <summary>Should be dropped</summary>
        </entry>
      </feed>`;

    const items = parseAtomOrRssFeed(atomXml, {
      sourceId: "llamacpp",
      sourceName: "llama.cpp Releases",
      sourceTier: "official_release",
      category: "engine",
    });

    expect(items).toHaveLength(1);
    expect(items[0]?.title).toContain("FlashAttention q8_0 KV");
    expect(items[0]?.summary).toBe("28% faster prefill for Qwen & Gemma.");
    expect(items[0]?.matchedTasks).toContain("rag_long_ctx");
  });

  it("parses Aider Polyglot YAML leaderboard and distinguishes open-weight leaders from cloud references", () => {
    const yaml = `
- model: closed-frontier-x
  pass_rate_2: 88.4
  percent_cases_well_formed: 99.1
  edit_format: diff
  date: 2026-09-01
- model: Qwen3-Coder-32B-Instruct
  pass_rate_2: 79.6
  percent_cases_well_formed: 97.5
  edit_format: diff
  date: 2026-11-15
- model: DeepSeek-R1-Distill-Qwen-14B
  pass_rate_2: 68.2
  edit_format: whole
  date: 2026-10-10
`;
    const lb = parseAiderLeaderboardYaml(yaml);
    expect(lb).toHaveLength(3);
    expect(lb[0]?.model).toBe("closed-frontier-x");
    expect(lb[0]?.creator).toBe("Closed / API");
    expect(lb[0]?.openWeight).toBe(false);
    expect(lb[1]?.model).toBe("Qwen3-Coder-32B-Instruct");
    expect(lb[1]?.openWeight).toBe(true);
    expect(lb[1]?.score).toBe("79.6%");
  });

  it("estimates VRAM budgets from parameter counts and infers task categories", () => {
    expect(estimateModelVramGbFromName("Qwen/Qwen3-Coder-14B-Instruct")).toBeCloseTo(10.6, 1);
    expect(estimateModelVramGbFromName("google/gemma-4-27b-it")).toBeCloseTo(19.5, 1);
    expect(inferMatchedTasks("Qwen3-VL-8B multimodal OCR vision checkpoint")).toEqual(
      expect.arrayContaining(["vision", "fast_slm", "overall"]),
    );
  });

  it("makes zero background requests before user click, scans trusted feeds on demand, filters unverified orgs, and caches in SQLite", async () => {
    let externalHits = 0;
    const feedServer = await startFakeServer((req, _body, res) => {
      externalHits++;
      const u = req.url ?? "/";
      if (u.startsWith("/atom/")) {
        res.setHeader("content-type", "application/atom+xml");
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
          <feed><entry>
            <title>Release for ${u}</title>
            <link href="https://github.com/ollama/ollama/releases/tag/v0.41.0"/>
            <updated>2026-12-09T20:00:00Z</updated>
            <summary>Added native Rust coding tool grammar &amp; KV quantization.</summary>
          </entry></feed>`);
        return;
      }
      if (u === "/aider.yml") {
        res.setHeader("content-type", "text/plain");
        res.end(`
- model: Qwen3-Rust-Coder-14B
  pass_rate_2: 81.2
  percent_cases_well_formed: 98.0
  edit_format: diff
  date: 2026-12-01
`);
        return;
      }
      if (u.startsWith("/hf/models")) {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify([
            {
              id: "Qwen/Qwen3-Coder-14B-GGUF",
              likes: 940,
              downloads: 125000,
              createdAt: "2026-12-05T10:00:00Z",
              pipeline_tag: "text-generation",
              tags: ["code", "rust", "license:apache-2.0"],
            },
            {
              id: "untrusted-random-user/trojan-coder-7b",
              likes: 99999,
              downloads: 500000,
              createdAt: "2026-12-08T10:00:00Z",
              pipeline_tag: "text-generation",
              tags: ["code", "rust"],
            },
          ]),
        );
        return;
      }
      if (u === "/hf/papers") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify([
            {
              paper: {
                id: "2612.01234",
                title: "Test-Time Compute Scaling for 14B Code Reasoning Models",
                summary: "Evaluates Rust & TypeScript synthesis on local quantized LLMs.",
                upvotes: 185,
                publishedAt: "2026-12-08T00:00:00Z",
              },
            },
          ]),
        );
        return;
      }
      if (u === "/hf/blog.xml") {
        res.setHeader("content-type", "application/rss+xml");
        res.end(`<?xml version="1.0"?><rss version="2.0"><channel><item>
          <title>Open LLM Coding Evaluation 2026</title>
          <link>https://huggingface.co/blog/open-coding-2026</link>
          <pubDate>Wed, 09 Dec 2026 12:00:00 GMT</pubDate>
          <description>Benchmarking open-weight coding models under 24 GB VRAM.</description>
        </item></channel></rss>`);
        return;
      }
      if (u.startsWith("/arxiv")) {
        res.setHeader("content-type", "application/atom+xml");
        res.end(`<?xml version="1.0"?><feed><entry>
          <title>KV Cache Compression for Long-Context Code Agents</title>
          <link href="https://huggingface.co/papers/2612.09999"/>
          <published>2026-12-07T00:00:00Z</published>
          <summary>Sub-8-bit KV cache study.</summary>
        </entry></feed>`);
        return;
      }
      if (u.startsWith("/hn")) {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            hits: [
              {
                objectID: "42001",
                title: "Devstral 24B achieves new SWE-bench open-weight record",
                url: "https://huggingface.co/mistralai",
                points: 412,
                created_at: "2026-12-09T15:00:00Z",
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    onCleanup(feedServer.close);

    const { app } = await bootApp({
      host: {
        gpu: async () => ({
          name: "NVIDIA GeForce RTX 5090 Laptop GPU",
          usedMb: 4096,
          totalMb: 24576,
          utilizationPct: 5,
        }),
        intelEndpoints: {
          llamaCppReleasesAtom: `${feedServer.url}/atom/llamacpp`,
          ollamaReleasesAtom: `${feedServer.url}/atom/ollama`,
          vllmReleasesAtom: `${feedServer.url}/atom/vllm`,
          aiderLeaderboardYaml: `${feedServer.url}/aider.yml`,
          hfTrendingModelsJson: `${feedServer.url}/hf/models`,
          hfDailyPapersJson: `${feedServer.url}/hf/papers`,
          hfBlogRss: `${feedServer.url}/hf/blog.xml`,
          arxivApiBase: `${feedServer.url}/arxiv`,
          hnAlgoliaBase: `${feedServer.url}/hn`,
          hfSearchModelsBase: `${feedServer.url}/hf/models`,
        },
      },
    });

    // 1. Strict opt-in guarantee: zero background network requests on startup
    expect(externalHits).toBe(0);
    const initial = await getJson<{ report: IntelRadarReport | null }>(app, "/api/intel/latest?task=coding");
    expect(initial.report).toBeNull();
    expect(externalHits).toBe(0);

    // 2. 1-Click user scan for Task X = coding ("Rust")
    const scanRes = await postJson(app, "/api/intel/scan", { task: "coding", customQuery: "Rust" });
    expect(scanRes.status).toBe(200);
    const { report } = (await scanRes.json()) as { report: IntelRadarReport };

    expect(externalHits).toBeGreaterThanOrEqual(9);
    expect(report.detectedVramGb).toBe(24);
    expect(report.task).toBe("coding");
    expect(report.customQuery).toBe("Rust");
    expect(report.sources.every((s) => s.status === "ok")).toBe(true);

    // Verified lab checkpoint included, untrusted random upload rejected!
    const recNames = report.recommendations.map((r) => r.modelName);
    expect(recNames.some((n) => n.includes("Qwen/Qwen3-Coder-14B-GGUF"))).toBe(true);
    expect(recNames.some((n) => n.includes("trojan-coder"))).toBe(false);
    expect(recNames.some((n) => n.includes("Qwen3-Rust-Coder-14B"))).toBe(true);

    // 14B fits 24 GB GPU
    const hfChallenger = report.recommendations.find((r) => r.modelName === "Qwen/Qwen3-Coder-14B-GGUF");
    expect(hfChallenger?.fitsDetectedGpu).toBe(true);
    expect(hfChallenger?.isLiveDiscovered).toBe(true);

    // Cached snapshot persisted in SQLite without re-hitting network
    const hitsAfterScan = externalHits;
    const cached = await getJson<{ report: IntelRadarReport | null }>(app, "/api/intel/latest?task=coding");
    expect(cached.report?.scannedAt).toBe(report.scannedAt);
    expect(externalHits).toBe(hitsAfterScan);
  });
});

describe("intel radar egress ([SEC-09])", () => {
  it("checks every redirect hop against the allowlist before following it", async () => {
    const srv = await startFakeServer((req, _body, res) => {
      if (req.url === "/to-metadata") {
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
      } else if (req.url === "/hop") {
        res.writeHead(301, { location: "/final" });
        res.end();
      } else {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("ok-final");
      }
    });
    onCleanup(srv.close);
    await expect(fetchTextSafe(`${srv.url}/to-metadata`, true)).rejects.toThrow(/Blocked untrusted intelligence host: 169\.254\.169\.254/);
    expect(await fetchTextSafe(`${srv.url}/hop`, true)).toBe("ok-final");
  });
});

describe("untrusted feed timestamps", () => {
  it("turns an unparseable date into a valid ISO time instead of an Invalid Date", async () => {
    const { toIsoOrNow } = await import("../src/intel-parsers.ts");
    for (const bad of ["", "2026-13-45", "garbage", undefined, 42]) expect(Number.isFinite(Date.parse(toIsoOrNow(bad)))).toBe(true);
    expect(toIsoOrNow("2026-12-01T10:00:00Z")).toBe("2026-12-01T10:00:00.000Z");
  });
});

describe("feed parsing on hostile input", () => {
  it("stays linear on 1.5 MB of unclosed tags, scripts and CDATA, and still parses normal feeds", () => {
    const meta = { sourceId: "x", sourceName: "x", sourceTier: "official_release" as const, category: "model_release" as const };
    const evil = [
      () => stripHtmlToText("<".repeat(1_500_000)),
      () => stripHtmlToText("<script".repeat(200_000)),
      () => stripHtmlToText("<![CDATA[".repeat(160_000)),
      () => parseAtomOrRssFeed("<entry>".repeat(200_000), meta),
      () => parseAtomOrRssFeed("<item>".repeat(250_000), meta),
    ];
    for (const run of evil) {
      const started = performance.now();
      run();
      expect(performance.now() - started).toBeLessThan(500);
    }
    // Entity-encoded markup (common in RSS descriptions) is decoded first, then stripped like any tag.
    expect(stripHtmlToText("<p>a <b>b</b></p><script>x()</script><![CDATA[c]]> &lt;i&gt;d&lt;/i&gt;")).toBe("a b c d");
    expect(tagBlocks("<entry id='1'><title>A</title></entry><entryx>no</entryx><ENTRY>b</ENTRY>", "entry")).toEqual(["<title>A</title>", "b"]);
  });
});
