/**
 * Curated fallback recommendations used when a live scan can't reach its sources. Static data, reviewed by hand;
 * live leaderboard and Hugging Face results are ranked above it.
 */
import type { IntelTaskCategory } from "@co/core";

export interface BaselineRecommendation {
  readonly id: string;
  readonly modelName: string;
  readonly creator: string;
  readonly ollamaTag: string | null;
  readonly url: string;
  readonly tasks: readonly IntelTaskCategory[];
  readonly keywords: readonly string[];
  readonly vramRequiredGb: number;
  readonly benchmarkSummary: string;
  readonly whyBestForTask: string;
  readonly license: string;
  readonly updatedAt: string;
}

export const VERIFIED_BASELINE_LEADERS: readonly BaselineRecommendation[] = [
  {
    id: "base-qwen38-27b",
    modelName: "Qwen3.8-27B (Dense / Hybrid-Attention)",
    creator: "Alibaba Qwen",
    ollamaTag: "qwen3.8:27b",
    url: "https://huggingface.co/Qwen",
    tasks: ["overall", "coding", "tool_use", "rag_long_ctx"],
    keywords: ["code", "typescript", "python", "rust", "sql", "refactor", "swe", "agent", "rag", "general"],
    vramRequiredGb: 18.5,
    benchmarkSummary: "SWE-bench Verified 72.4% · Terminal-Bench 2.1 73.0% · BFCL Multi-Turn Top Open-Weight ≤32B",
    whyBestForTask:
      "Top single-24GB-GPU dense generalist and coding specialist. Hybrid full/sliding attention cuts KV cache VRAM while dominating multi-file editing and strict JSON tool schemas.",
    license: "Apache-2.0",
    updatedAt: "2026-04-01",
  },
  {
    id: "base-qwen3-30b-a3b",
    modelName: "Qwen3-30B-A3B (Sparse MoE, 3B Active)",
    creator: "Alibaba Qwen",
    ollamaTag: "qwen3:30b-a3b",
    url: "https://huggingface.co/Qwen",
    tasks: ["overall", "rag_long_ctx", "tool_use"],
    keywords: ["fast", "moe", "speed", "chat", "summarization", "rag", "translation", "multilingual"],
    vramRequiredGb: 19.5,
    benchmarkSummary: "30B knowledge capacity at ~3×–4× dense decode tok/s (3.3B active parameters)",
    whyBestForTask:
      "Delivers 30B-class factual breadth and RAG synthesis at sub-4B inference latency—ideal when responsiveness matters on a 24 GB card.",
    license: "Apache-2.0",
    updatedAt: "2026-03-15",
  },
  {
    id: "base-gemma4-27b",
    modelName: "Gemma-4-27B-IT",
    creator: "Google DeepMind",
    ollamaTag: "gemma4:27b",
    url: "https://huggingface.co/google",
    tasks: ["reasoning", "overall", "vision"],
    keywords: ["math", "stem", "logic", "proof", "writing", "creative", "multilingual", "science", "physics"],
    vramRequiredGb: 18.5,
    benchmarkSummary: "GPQA-Diamond & MATH-500 Leader in ≤30B Dense Class · Native Multimodal",
    whyBestForTask:
      "Exceptional formal math, scientific reasoning, and nuanced prose with strong architectural diversity when cross-checking Qwen checkpoints.",
    license: "Gemma",
    updatedAt: "2026-03-20",
  },
  {
    id: "base-deepseek-r1-32b",
    modelName: "DeepSeek-R1-Distill-Qwen-32B",
    creator: "DeepSeek",
    ollamaTag: "deepseek-r1:32b",
    url: "https://huggingface.co/deepseek-ai",
    tasks: ["reasoning", "coding"],
    keywords: ["math", "aime", "proof", "algorithm", "competitive", "logic", " puzzle"],
    vramRequiredGb: 21.5,
    benchmarkSummary: "AIME 2024 72.6% · MATH-500 94.3% · LiveCodeBench 57.2%",
    whyBestForTask:
      "Dedicated RL-distilled reasoning specialist for hard algorithmic proofs and multi-hop deduction; fits 24 GB VRAM at Q4_K_M with q8_0 KV cache.",
    license: "MIT",
    updatedAt: "2026-01-25",
  },
  {
    id: "base-devstral-24b",
    modelName: "Devstral-Small-24B",
    creator: "Mistral AI & All Hands",
    ollamaTag: "devstral:24b",
    url: "https://huggingface.co/mistralai",
    tasks: ["coding", "tool_use"],
    keywords: ["swe", "repo", "git", "bug", "patch", "edit", "agent", "rust", "c++", "java"],
    vramRequiredGb: 16.0,
    benchmarkSummary: "SWE-bench Verified Open-Weight Agent Leader in 24B Class",
    whyBestForTask:
      "Purpose-trained on real repository navigation, surgical diff patching, and test-driven repair loops while leaving 8 GB KV headroom on 24 GB GPUs.",
    license: "Apache-2.0",
    updatedAt: "2026-05-01",
  },
  {
    id: "base-qwen35-9b",
    modelName: "Qwen3.5-9B (Q5_K_M / Q6_K)",
    creator: "Alibaba Qwen",
    ollamaTag: "qwen3.5:9b",
    url: "https://huggingface.co/Qwen",
    tasks: ["fast_slm", "tool_use", "coding"],
    keywords: ["fast", "small", "laptop", "8gb", "12gb", "worker", "json", "schema", "low vram"],
    vramRequiredGb: 7.2,
    benchmarkSummary: "BFCL Function-Calling & LiveBench #1 Sub-10B Open-Weight SLM",
    whyBestForTask:
      "Best intelligence-per-GB under 10B parameters. Running Q5_K_M or Q6_K fits easily in 8–12 GB VRAM and avoids 4-bit package-name hallucinations.",
    license: "Apache-2.0",
    updatedAt: "2026-03-10",
  },
  {
    id: "base-phi4-14b",
    modelName: "Phi-4-Reasoning-Plus (14B)",
    creator: "Microsoft Research",
    ollamaTag: "phi4-reasoning:14b",
    url: "https://huggingface.co/microsoft",
    tasks: ["fast_slm", "reasoning"],
    keywords: ["math", "stem", "14b", "12gb", "16gb", "logic", "compact"],
    vramRequiredGb: 10.5,
    benchmarkSummary: "AIME & Omni-MATH Top Performer in ≤14B Parameter Envelope",
    whyBestForTask:
      "Outpunches 30B+ models on formal math and STEM logic while fitting comfortably on 12–16 GB midrange GPUs.",
    license: "MIT",
    updatedAt: "2026-04-15",
  },
  {
    id: "base-qwen25-vl-7b",
    modelName: "Qwen3-VL-8B / Qwen2.5-VL-7B",
    creator: "Alibaba Qwen",
    ollamaTag: "qwen2.5vl:7b",
    url: "https://huggingface.co/Qwen",
    tasks: ["vision", "fast_slm"],
    keywords: ["vision", "ocr", "pdf", "document", "screenshot", "ui", "diagram", "image", "chart"],
    vramRequiredGb: 6.8,
    benchmarkSummary: "DocVQA · ChartQA · MMMU Open-Weight Sub-10B Multimodal Leader",
    whyBestForTask:
      "State-of-the-art local document OCR, table extraction, and UI screenshot grounding with dynamic resolution support under 7 GB VRAM.",
    license: "Apache-2.0",
    updatedAt: "2026-03-01",
  },
  {
    id: "base-qwen3-embed-06b",
    modelName: "Qwen3-Embedding-0.6B",
    creator: "Alibaba Qwen",
    ollamaTag: "qwen3-embedding:0.6b",
    url: "https://huggingface.co/Qwen/Qwen3-Embedding-0.6B",
    tasks: ["embeddings", "rag_long_ctx"],
    keywords: ["embedding", "vector", "rag", "search", "retrieval", "code search"],
    vramRequiredGb: 0.8,
    benchmarkSummary: "MTEB Multilingual & Code Retrieval #1 Sub-1B Dense Embedder",
    whyBestForTask:
      "Co-resides alongside your generative model in <800 MB without causing Ollama swap thrashing, upgrading SQLite FTS5 BM25 to full Hybrid RRF.",
    license: "Apache-2.0",
    updatedAt: "2026-06-05",
  },
  {
    id: "base-bge-m3",
    modelName: "BAAI BGE-M3 (568M)",
    creator: "BAAI",
    ollamaTag: "bge-m3",
    url: "https://huggingface.co/BAAI/bge-m3",
    tasks: ["embeddings"],
    keywords: ["embedding", "multilingual", "dense", "retrieval", "rag", "8k"],
    vramRequiredGb: 1.2,
    benchmarkSummary: "100+ Languages · 8,192-Token Context Retrieval Benchmark Staple",
    whyBestForTask:
      "Battle-tested 8K-context multilingual embedding model for cross-lingual document repositories.",
    license: "MIT",
    updatedAt: "2025-11-10",
  },
  {
    id: "base-heavy-ref",
    modelName: "DeepSeek-V3 / Qwen3-235B-A22B (Multi-GPU Reference)",
    creator: "DeepSeek / Alibaba Qwen",
    ollamaTag: null,
    url: "https://huggingface.co/Qwen",
    tasks: ["overall", "coding", "reasoning"],
    keywords: ["frontier", "server", "cluster", "reference"],
    vramRequiredGb: 140,
    benchmarkSummary: "Frontier Open-Weight Overall Ceiling (LiveBench / Arena Open-Weight #1)",
    whyBestForTask:
      "Included as the unquantized open-weight ceiling reference; requires >128 GB unified/multi-GPU memory rather than a single 24 GB workstation GPU.",
    license: "Apache-2.0 / MIT",
    updatedAt: "2026-05-10",
  },
];

