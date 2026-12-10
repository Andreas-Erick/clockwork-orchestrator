# Clockwork Orchestrator: design research, gaps, and v1 decisions

Date: 2026-12-09. Scope: a desktop + web app in which the user chats with and delegates work to local AI models, using any local backend that plugs in. This is the working research behind the v1 design; the ADRs in [`docs/adr/`](../adr/) record the decisions that came out of it.

**Reference machine** (where the [LOCAL] measurements below were taken):

- A Windows 11 laptop with a 24 GB RTX-class GPU that also drives the display (about 1.3 GB in use while idle).
- Ollama 0.40 with an 8B and a 27B (hybrid-attention, 262K native context) Qwen model, both Q4_K_M.
- Node 24, no Python.
- **Lesson that shaped the engine launcher:** setting `OLLAMA_HOST=0.0.0.0` makes Ollama listen on every network interface, and its auth (`OLLAMA_AUTH`) defaults to `false` ([envconfig/config.go](https://raw.githubusercontent.com/ollama/ollama/main/envconfig/config.go)), so anyone on the LAN can use the models. The app's engine launcher refuses to start an engine configured that way.

Citation conventions:
- **[MS]**, **[MI]** and **[SC]** are three private research reports (not distributed with this repository): *Scientific Task-to-Model Assignment and the 2026 Local AI Landscape* [MS], *Extracting Frontier-Grade Intelligence from Local Non-Frontier Models* [MI], and *Running Local AI Models Safely and Responsively* [SC]. Code comments cite them as `[MI] p.N`; every claim used in the design is restated below together with the public sources it rests on.
- `p.N` = page in that report.
- **[LOCAL]** = measured on the reference machine with the installed Ollama.

---

## 1. Summaries of the three research reports

### 1.1 [MS] *Scientific Task-to-Model Assignment and the 2026 Local AI Landscape* (39 pp., about 18 pp. of body text, the rest citations)

**What it covers:**
- Routing tasks to the smallest model that can do them, using a five-tier hierarchy:
  - Tier 0: deterministic rules, SQL, or a cache.
  - Tier 1: encoders such as ModernBERT and GLiNER2.
  - Tier 2: small language models (SLMs, 2–14B).
  - Tier 3: workstation models (27–31B).
  - Tier 4: frontier cloud models.
  (p.1–3)
- Pre-generation routers versus post-generation cascades. Cost formulas are given (p.4–5).
- Hardware physics: decode speed is bound by memory bandwidth, and a KV-cache formula is given (p.7–8).
- Total cost of ownership (TCO), licensing, the EU AI Act, and supply-chain security (p.10–14).
- Serving engines (p.14–17), quantization (p.17–18), and constrained decoding (p.18).
- Model leaders by category (p.21–25) and a 7-phase playbook with a 10-point checklist (p.26–28).

**Concrete recommendations and numbers:**
- Models for the 24–32 GB tier:
  - **Qwen3.8-27B** is the dense generalist (Apache 2.0). Scores: 89.2% GPQA Diamond, 61.7% SWE-bench Pro, 90.3% LiveCodeBench v6, 89.75% ExtractBench, 82.43% LegalBench (p.21–23).
  - On strict 25-turn Terminal-Bench 4.0 it scores only **5.6%**, down 67.4 points from its v2.1 score. Open models fall off a cliff on long autonomous agent runs (p.20, p.21).
  - Gemma 4 31B / 26B-A4B is strong at math, but "should not be assigned SWE bug-fixing loops" (p.21).
  - Qwen3.5-9B, Granite 4.2 8B, and Ministral 3 8B are reliable small tool-callers (p.22, p.24).
- Overthinking: send routine tasks to non-reasoning models, or set reasoning to none/low. Reasoning models add 100–700+ redundant thinking tokens on easy tasks (p.4).
- Tool catalogs: past 15–20 MCP tools, add a tool-router step that narrows the choice to 5–10 schemas per turn. The reason: 0.90^5 means only 59% of five-step runs complete (p.26).
- Sizing rule: VRAM ≥ weights + (per-request KV × concurrency) + 3 GB of headroom (p.26).
- Multi-step agents: per-step confidence calibration does not carry over to the whole trajectory, so put deterministic schema checks between tool calls (p.6).
- **Constraint tax / tool suppression** (arXiv:2606.25605): if tool calling and a forced `response_format` are switched on in the same call, tool-call tokens get masked out and the model invents answers. Fix it with two-pass execution: run the tool turns without a schema, then do a final formatting pass with the schema and no tools (p.18, p.27).
- Ollama and llama.cpp work well for one user, but form a FIFO bottleneck beyond about 5–8 concurrent users. They suit "single-user or ≤3 concurrent tools" (p.14–16).
- Coding and multi-tool MCP work should prefer Q5_K_M, Q6_K, FP8 or higher over 4-bit integer post-training quantization (PTQ). The 4-bit kind raises package-name hallucination and tool-call errors (p.17).
- Security: load safetensors only, pin hashes, sandbox tools in containers with no credentials, block 169.254.169.254, and require human approval before write or delete operations (p.14, p.27).
- Evaluation: a golden set of ≥300 cases per route, split 60/15/15/10 (p.27).

### 1.2 [MI] *Extracting Frontier-Grade Intelligence from Local Non-Frontier Models* (29 pp., about 20 pp. of body text)

**What it covers:**
- Compound AI systems around small models: their failure modes, quantization, prompt-format variance, prompt compilers (DSPy, GEPA), sampling, structured output, RAG, test-time compute, multi-model orchestration, and LoRA/RLVR (reinforcement learning with verifiable rewards).

**Concrete recommendations and numbers:**
- Small models fall apart when given multi-step instructions. Splitting them into single-step calls improved accuracy by **56%** (Minions, p.2). Intrinsic self-correction does not work (p.2). Extrinsic verifiers (tests, static analyzers, interpreters) do (p.15).
- Effective context is much smaller than the advertised window. Keep each worker call within roughly **4K–16K tokens** for 7–8B models (p.13, p.21).
- Prefer the largest model that fits at 4–8 bits. A 32B model at Q4_K_M (about 19.9 GB) beats an 8B model at FP16 (p.3, p.5). Do not go below about 4 bits for reasoning (p.7).
- Never drop the KV cache to 2–4 bits. That causes silent refusal and safety collapse (p.7–8). q8_0 or FP8 is fine (see [SC]).
- Prompt stability: use the model's exact chat template, an enumerated output label set, and few-shot examples. Together these cut format variance from 20–30% to 2–3% (p.8). Do not add "think step by step" to thinking models (p.8–9).
- Sampling: **min_p = 0.1** (p.12).
- Structured output:
  - For reasoning tasks, use a two-pass natural-language-then-JSON pipeline.
  - For a single pass, put the reasoning key **first** in the schema and the answer key last.
  - Grammar-constrained decoding removes 100% of syntax errors (p.12–13).
- Thinking budgets: about 1K tokens for easy problems, 5K–7.5K for hard ones. Never leave the cap at 16K–32K uncapped: the wrong-flip ratio reaches 7.55× at 16K (p.17). Early exit if the answer oscillates more than twice (p.18).
- Orchestration evidence:
  - ToolOrchestra: an 8B orchestrator beat GPT-5 on HLE.
  - Mixture-of-Agents: give the largest model the aggregator role.
  - MinionS: a local 8B model reached 97.9% of frontier accuracy (p.18–19).
- Prioritized playbook: seven steps (p.21–22).

### 1.3 [SC] *Running Local AI Models Safely and Responsively* (33 pp., about 20 pp. of body text)

**What it covers:**
- GPU and VRAM thermals, power transients, and power capping versus SM clock locking (p.2–9).
- Windows desktop responsiveness:
  - TDR (timeout detection and recovery) and WDDM preemption.
  - VRAM silently spilling into shared system memory over PCIe.
  - CPU thread contention.
  (p.10–13)
- A memory budget formula (p.14–16), quantization tables (p.16–18), and per-runtime co-tenancy flags for llama.cpp, Ollama, vLLM, and MLX (p.18–21). Then OS sandboxing (p.21–23) and telemetry (p.23–25).

**Concrete recommendations and numbers:**
- **Memory budget:** M_total = weights + KV + compute (0.5–2.5 GB) + display/OS (1.5–4.0 GB when the monitor is attached to the discrete GPU) (p.15–16).
- KV bytes = 2 × L × H_kv × D_h × C × S × B_elem. In words: 2 × layers × KV heads × head dimension × context length × slots × bytes per element (p.16).
- Qwen3.8-27B 4-bit builds use 5.59–6.05 bits per weight (BPW), giving 19.4–21.0 GB (p.15). The local `qwen3.8:27b` Q4_K_M file is 17 GB [LOCAL].
- If total VRAM use goes even 500 MiB over the limit, Windows silently spills into shared GPU memory, and prompt processing slows by **3–5×** (p.11).
  - Fix: NVIDIA Control Panel → "CUDA - Sysmem Fallback Policy: Prefer No Sysmem Fallback" for the runner executable (p.13).
- Ollama settings for one shared desktop (p.19–20):
  - `OLLAMA_GPU_OVERHEAD=2147483648` (2 GiB of headroom).
  - `OLLAMA_FLASH_ATTENTION=1` + `OLLAMA_KV_CACHE_TYPE=q8_0`.
  - `OLLAMA_NUM_PARALLEL=1` and `OLLAMA_MAX_LOADED_MODELS=1`.
  - `OLLAMA_KEEP_ALIVE=2m` or `30s`.
- llama.cpp settings: `-c 8192..32768` (never 0), `-ub 128/256`, flash attention on, `q8_0` K and V, threads = physical P-cores − 2, `--no-mmap` when fully offloaded to the GPU (p.19–20).
- Ollama on Windows starts its runner at Above Normal priority (PR #6905). Lower it to BelowNormal and restrict its CPU affinity, or use EcoQoS. Never use Job Object hard CPU caps (p.13, p.22).
- Never disable TDR. Raising TdrDelay to about 10 s is an acceptable safety net (p.22).
- Never trust nvidia-smi's "GPU-Util %". On Windows, watch HWiNFO memory junction temperature and Task Manager's "Shared GPU memory" (p.23).
- Power: cap the board at 65–75% of rated power. An RTX 5090 capped from 600→400 W loses only 1.4% of decode speed (p.8–9). Note: this is a laptop GPU, and its power is managed by the OEM/firmware.

---

## 2. Gaps: what is needed to build the app that the PDFs do not cover (or cover only vaguely)

| # | Gap | PDF coverage | Why it changes design |
|---|---|---|---|
| G1 | Real backend HTTP APIs: chat, streaming, tools, structured output, keep_alive/num_ctx | None. Env vars only ([SC] p.19) | This is the core integration surface. |
| G2 | How several models actually share 24 GB on *this* machine | Formula only ([SC] p.15) | Decides whether the orchestrator and workers can be resident at the same time. |
| G3 | Ollama's actual default context length and parallelism | [SC] p.19 suggests values, but not the defaults | The defaults silently use VRAM. |
| G4 | Cancelling in-flight generation | None | The UI needs Stop and timeouts. |
| G5 | Detecting loaded models and VRAM (introspection) | `nvidia-smi` only | The scheduler needs this to avoid thrashing. |
| G6 | Multi-backend: differences between llama.cpp, LM Studio, and vLLM; auto-detection | Engine comparison only ([MS] p.16) | The app must not be Ollama-only. |
| G7 | Delegation architecture for small local models | Research-level only ([MI] p.18; [MS] p.26) | Needs concrete loop caps and two-pass rules. |
| G8 | Sandboxing filesystem and shell tools on Windows | Linux containers only ([MS] p.27; [SC] p.21) | Windows plus Node, without Docker by default. |
| G9 | Persistence of chats and tasks | None | Data model and driver choice. |
| G10 | App stack: web plus desktop from one codebase, without Python | None | Electron vs Tauri, and how to package the Node server. |
| G11 | Security of the web mode (binding, auth, CORS, DNS rebinding) | None | The server can run tools. |
| G12 | MCP support | Benchmarks only ([MS] p.22) | Transport and security rules. |

---

## 3. Gap research (primary sources plus local measurement)

### G1. The Ollama API (native and OpenAI-compatible)

**Native `/api/chat`:**
- Request fields: `model`, `messages` (each with role `system|user|assistant|tool`, plus `thinking`, `images`, `tool_calls`, `tool_name`), `tools`, `think` (a boolean or `low|medium|high|max`), `format` (`"json"` or a **JSON Schema**), `options` (for example `num_ctx`, `temperature`, `num_predict`), `stream`, and `keep_alive` (default `5m`). Source: [ollama docs/api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md), which notes it is moving to [docs.ollama.com/api](https://docs.ollama.com/api).
- Streaming is a series of JSON objects with `done:false`. The final object has `done:true`, `done_reason` (`stop|load|unload|...`), and timing and count statistics (same source).
- Tool calls arrive in `message.tool_calls[].function{name, arguments(object)}`. Tool results go back with `role:"tool"` and `tool_name` (same source).
- Loading a model: send `/api/generate` with no prompt, or `/api/chat` with empty `messages`. Unloading: send the same request with `keep_alive: 0` (same source).

**Checked on the reference machine [LOCAL]:**
- `format` with a JSON schema on `qwen3:8b` with `think:false` returned valid schema-conformant JSON at about **99 tok/s** of decode.

**OpenAI-compatible `/v1`** ([docs.ollama.com/api/openai-compatibility](https://docs.ollama.com/api/openai-compatibility)):
- Endpoints: `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/embeddings`, `/v1/responses` (non-stateful), and audio.
- Supported: `tools`, `response_format`, `stream_options.include_usage`, and `reasoning_effort`.
- **Not supported:** `tool_choice`, `n`, `logprobs`.
- **There is no way to set `num_ctx` over /v1.** The doc says: "The OpenAI API does not have a way of setting the context size"; the workaround is a Modelfile. **Design consequence:** the Ollama adapter should use the native `/api/chat` so it can control `num_ctx`, `keep_alive`, and `think` per request.

**Checked on the reference machine [LOCAL]:** a streamed `/v1/chat/completions` request with tools emits the **whole tool call in one delta** (`id`, `name`, and the full `arguments` string), then `finish_reason:"tool_calls"`. OpenAI's own format streams `arguments` as fragments keyed by `index` ([OpenAI streaming reference](https://platform.openai.com/docs/api-reference/chat-streaming)). The shared stream parser therefore has to accumulate fragments by `index` either way.

### G2/G3. VRAM sharing, defaults, and eviction (Ollama)

**From the docs** ([docs.ollama.com/faq](https://docs.ollama.com/faq); [envconfig/config.go](https://raw.githubusercontent.com/ollama/ollama/main/envconfig/config.go)):
- `OLLAMA_NUM_PARALLEL` defaults to `0`, meaning the backend default. The FAQ says it is 1 for non-MLX backends.
- `OLLAMA_MAX_LOADED_MODELS`: the code default is `0`. The FAQ says "3 × number of GPUs".
- `OLLAMA_MAX_QUEUE` = 512.
- Parallel slots multiply the context: the FAQ's example is "2K context with 4 parallel → 8K".
- If a new model does not fit, its requests are queued and idle models are unloaded. On GPU, a model must fit fully in VRAM to load alongside others.
- `OLLAMA_KV_CACHE_TYPE` (`f16` default, `q8_0` ≈ ½ the memory, `q4_0` ≈ ¼) is **global** and requires flash attention.
- `OLLAMA_GPU_OVERHEAD` defaults to 0.
- `OLLAMA_LOAD_TIMEOUT` = 5m.
- `OLLAMA_ORIGINS`: the built-in list includes localhost plus the `app://`, `file://`, `tauri://`, and `vscode` schemes.

**Default context length:**
- [docs.ollama.com/context-length](https://docs.ollama.com/context-length) and the config.go comment say it is VRAM-tiered: <24 GiB → 4K, 24–48 GiB → 32K, ≥48 GiB → 256K.
- The FAQ still says 4096. The two sources conflict.
- **[LOCAL]** A load with no `num_ctx` got `context_length: 32768` (`qwen3:8b`, 9.99 GB resident). On this 24463 MiB GPU, Ollama therefore picks the **32K tier**.
- The docs recommend ≥64K for agents and coding tools. That does not fit next to anything else here (see below).

**Measurements on the reference machine [LOCAL]:**

| Configuration | `/api/ps` size_vram | nvidia-smi used (incl. ~1.3 GB idle) |
|---|---|---|
| `qwen3.8:27b` @ num_ctx 32768 | 17.40 GB | **21,269 MiB** (≈ 20.0 GB attributable to the model) |
| `qwen3:8b` @ 8192 | 6.31 GB | 7,593 MiB |
| `qwen3:8b` @ default 32768 | 9.99 GB | – |

- **Loading `qwen3:8b` (8K) while `qwen3.8:27b` (32K) was resident evicted the 27B.** The two cannot be co-resident at useful context sizes on 24 GB.
- `/api/ps` `size_vram` **under-reports** real usage by about 2.5–3 GB for the 27B; compute buffers and recurrent state are probably not counted. The scheduler should therefore get a second opinion from `nvidia-smi --query-gpu=memory.used`, or reserve a margin.
- Swap cost, measured with a warm OS file cache: loading the 27B took **about 8.7 s** wall time; the 8B took **about 4.2 s**.
- KV math from `/api/show` metadata, using the [SC] p.16 formula:
  - `qwen3.8:27b`: 65 blocks, full attention every 4th layer (≈16 full-attention layers), 4 KV heads × 256 dimensions. That gives ≈ 64 KiB/token at f16: ≈ 2 GiB at 32K and ≈ 4 GiB at 64K, plus fixed recurrent state. This matches the [MS] chart on p.9 (8.0 GiB at 128K).
  - `qwen3:8b`: 36 layers × 8 KV heads × 128 dimensions ≈ 144 KiB/token, so ≈ 4.5 GiB at 32K.
- **Implication:** the 27B with 32K context and `NUM_PARALLEL=1` leaves about 3 GB free. Going to 64K, or adding a second slot, needs `OLLAMA_KV_CACHE_TYPE=q8_0` and should be measured before relying on it.

### G4. Cancellation

- The Ollama docs do not describe what happens when a client disconnects ([api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md)).
- **[LOCAL]** test: during a 3000-token stream the GPU ran at 93% / 145 W. One to three seconds after the client was killed, it dropped to 11–13% / 35 W. **Closing the HTTP connection stops generation in Ollama 0.40.11.**
- Design consequence: `AbortController.abort()` on the `fetch` is enough. There is no separate cancel endpoint.
- llama-server documents an explicit `response.cancel` only for its realtime/websocket endpoints. Its README does not describe HTTP disconnect handling ([llama.cpp server README](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)). Treat abort-on-disconnect as needing verification per backend.
- MCP is the opposite case: for Streamable HTTP, a disconnect "SHOULD NOT be interpreted as the client cancelling", and clients must send `CancelledNotification` ([MCP transports 2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)).

### G5. Introspection

- **Ollama:**
  - `GET /api/ps` lists loaded models. **[LOCAL]** in 0.40.11 it also returns `context_length` and `runner`, which the api.md doc does not show (version-specific).
  - `POST /api/show` returns `capabilities` (`tools`, `thinking`, `vision`) and `model_info`, including the architecture constants needed for the KV math.
  - `GET /api/version` and `GET /api/tags` are also available.
  - Source: [api.md](https://raw.githubusercontent.com/ollama/ollama/main/docs/api.md).
- **llama-server:**
  - `GET /health`: 503 while loading, 200 when ready.
  - `GET /slots` (`?fail_on_no_slot=1` returns 503 when no slot is free).
  - `GET /props`.
  - `GET /metrics` (needs `--metrics`).
  - In router mode, `GET /models` reports `status.value ∈ {unloaded, loading, loaded, sleeping, downloading, incomplete}`, and there are load/unload endpoints (`{"model": ...}` → `{"success": true}`).
  - Source: [README](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md).
- **LM Studio:**
  - `GET /api/v1/models` returns `loaded_instances[].config` (context_length, parallel, flash_attention), `capabilities.trained_for_tool_use`, `vision`, `reasoning`, and `quantization.bits_per_weight` ([LM Studio REST list](https://lmstudio.ai/docs/developer/rest/list)).
- **No backend reports total VRAM truthfully.** Use `nvidia-smi --query-gpu=memory.used,memory.total --format=csv` as the source of truth on NVIDIA. [SC] p.23 also warns not to trust GPU-Util %.

### G6. Multi-backend comparison

| | Ollama 0.40.11 | llama-server (llama.cpp) | LM Studio | vLLM |
|---|---|---|---|---|
| Default bind/port | 127.0.0.1:11434 ([config.go](https://raw.githubusercontent.com/ollama/ollama/main/envconfig/config.go)) | 127.0.0.1:**9931** per current README (older builds used 8080; probe both) ([README](https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md)) | 1234 in all doc examples ([LM Studio dev docs](https://lmstudio.ai/docs/developer)) | Linux/WSL only. "vLLM does not support Windows natively"; needs Python 3.11–3.14 ([vLLM install](https://docs.vllm.ai/en/latest/getting_started/installation/gpu.html)). Port 8000 is the usual default (not verified here). |
| `/v1/chat/completions` | Yes (no `tool_choice`, no `num_ctx`) | Yes | Yes | Yes |
| Native API | `/api/chat`, `/api/ps`, `/api/show` | `/health`, `/slots`, `/props`, router `/models` | `/api/v1/chat`, `/api/v1/models`, `/api/v1/models/load`, `unload` ([REST](https://lmstudio.ai/docs/developer/rest)) | OpenAI surface |
| Structured output | `format`: JSON Schema | `response_format` `json_object` / `json_schema`, `--grammar`, `--json-schema` | "typed JSON outputs that validate against a JSON schema" | Yes (XGrammar default per [MS] p.18) |
| Tool calling | Yes. **[LOCAL]** the streamed call arrives whole in one delta | Yes. Needs `--jinja` (on by default) and a tool-capable template | Yes, plus MCP | Yes |
| Load/unload | Empty request / `keep_alive:0` | Router-mode endpoints; `--models-max` (default 4) | REST load (`context_length`, `flash_attention`, ...) and unload; JIT loading on by default; JIT TTL 60 min; auto-evict keeps 1 JIT model ([TTL doc](https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict)) | One model per server |
| Concurrency | `OLLAMA_NUM_PARALLEL` (multiplies context) | `-np` slots, `--kv-unified` shared pool by default, continuous batching | `parallel` in the load config | PagedAttention plus continuous batching |
| Auth | None by default (`OLLAMA_AUTH=false`) | `--api-key` / `LLAMA_API_KEY` | Off by default; Bearer tokens when enabled ([auth](https://lmstudio.ai/docs/developer/core/authentication)) | `--api-key` |
| Cancellation | Disconnect stops it **[LOCAL]** | Not documented for HTTP | Not documented | Not verified |

**Auto-detection (v1):**
- On startup and every 30 s, probe in parallel with `AbortSignal.timeout(750)`:
  - Ollama: `GET :11434/api/version`.
  - LM Studio: `GET :1234/api/v1/models`.
  - llama-server: `GET :9931/health` and `:8080/health`, then `/props`.
  - Any user-added OpenAI-compatible URL: `GET <url>/v1/models`.
- Validate every response with a Zod schema before marking a backend "present". This avoids false positives from other services on 8080 or 8000.

### G7. Delegation with small local models

What the evidence supports:
- Decompose work into single-step calls ([MI] p.2, +56%).
- Use external verifiers ([MI] p.15).
- Cap thinking at about 1K tokens for easy work and 5–7.5K for hard work ([MI] p.17).
- Expose at most 5–10 tool schemas per turn ([MS] p.26).
- Never combine tools with a forced schema in one call ([MS] p.18).
- Use deterministic checks between steps ([MS] p.6).
- Qwen3.8-27B is strong on single-pass tasks but collapses on 25-turn unattended runs: 5.6% on Terminal-Bench 4.0 ([MS] p.20).

Therefore:
- **Orchestrator–worker with short worker loops** (≤8 tool iterations, explicit token caps).
- A plan that is a validated JSON document, not free-form chat.
- Human checkpoints between phases.
- No long autonomous chains.

### G8. Sandboxing tools on Windows

- The Node permission model (`--permission`, `--allow-fs-read/write`, `--allow-child-process`) has been Stable since v23.5 / v22.13. It is explicitly **"not a security boundary"**: symlinks are followed outside the granted paths, existing file descriptors bypass it, and "malicious code can bypass" it ([Node 24 permissions](https://nodejs.org/docs/latest-v24.x/api/permissions.html)). It is useful as a seat belt for the tool-runner process, not as isolation.
- [MS] p.27 and [SC] p.21 recommend containers with no credentials and metadata IP 169.254.169.254 blocked. Docker/Podman on Windows means WSL2, and Docker is not installed here.
- v1 boundary: **the app itself enforces these rules:**
  - A workspace-root allowlist with paths canonicalized via `fs.realpath`, refusing anything that resolves outside the root (which handles symlinks).
  - Read-only tools run freely.
  - Every mutating tool (write, delete, shell, network) needs explicit per-call user approval that shows the exact diff or command.
  - Shell commands run via `child_process.spawn` with `shell:false`, an argv array, a timeout plus `AbortSignal`, a scrubbed env (no tokens), and cwd fixed to the workspace.
- Optional later: run the tool runner as a separate `node --permission` child process, plus a WSL/container runner.

### G9. Persistence

- `node:sqlite` in Node 24 is **Stability 1.2, Release candidate (since v24.15.0)**. It needs no flag and offers a synchronous `DatabaseSync` API ([Node 24 sqlite](https://nodejs.org/docs/latest-v24.x/api/sqlite.html)).
- It has zero dependencies and supports `PRAGMA journal_mode=WAL` like any SQLite.
- Alternative: better-sqlite3 (MIT; a native addon that must be rebuilt for Electron's ABI).
- Caveat: inside Electron, `node:sqlite` exists only if Electron's bundled Node version ships it. Verify this against the chosen Electron version's Node version before committing.

### G10. Desktop + web from one codebase

**Tauri v2:**
- Windows prerequisites: MS C++ Build Tools ("Desktop development with C++"), WebView2 (preinstalled on Windows 10 1803+), and **Rust via rustup with the MSVC toolchain** ([prerequisites](https://v2.tauri.app/start/prerequisites/)).
- A Node backend has to ship as a **sidecar binary**. The official guide compiles it with `@yao-pkg/pkg`, names it `my-sidecar-<target-triple>.exe` under `bundle.externalBin`, and grants `shell:allow-execute` with `sidecar:true` in capabilities ([Node sidecar guide](https://v2.tauri.app/learn/sidecar-nodejs/)).
- The alternative, Node SEA, is **Stability 1.1 (active development), CommonJS single-script only**; `require()` loads only built-ins, so the server must be bundled into one file ([Node 24 SEA](https://nodejs.org/docs/latest-v24.x/api/single-executable-applications.html)).
- The updater requires signing, and that "cannot be disabled" ([updater](https://v2.tauri.app/plugin/updater/)).
- Tray, global shortcut, and notifications are official plugins (same site).

**Electron:**
- Bundles Chromium plus Node.
- `utilityProcess.fork()` runs a Node child "with Node.js and Message ports enabled" ([utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process)). This is a natural host for the same Node server used in web mode, with no extra toolchain or packaging step.
- Auto-update: built-in `autoUpdater` (Squirrel.Windows), or the free update.electronjs.org for public GitHub repos ([updates](https://www.electronjs.org/docs/latest/tutorial/updates)).
- Must follow the 20-item security checklist: contextIsolation, sandbox, no nodeIntegration, CSP, validate IPC sender, avoid `file://`, and so on ([security](https://www.electronjs.org/docs/latest/tutorial/security)).
- Bundle size: Electron installers are typically ~100 MB because they ship Chromium, while Tauri uses the system WebView2. The Tauri docs claim "very small binaries" without numbers ([size](https://v2.tauri.app/concept/size/)). This is approximate and not measured here.

### G11. Web-mode security

- The server can run tools and reach model backends, so it is effectively remote code execution if exposed.
- The MCP spec's rules for local HTTP servers apply directly ([transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)):
  - **Validate `Origin` on every connection** (DNS rebinding) and return 403 if it is invalid.
  - **Bind 127.0.0.1, not 0.0.0.0.**
  - **Authenticate all connections.**
- Ollama's own default CORS allowlist accepts the `app://`, `file://`, and `tauri://` schemes ([config.go](https://raw.githubusercontent.com/ollama/ollama/main/envconfig/config.go)). With `OLLAMA_HOST=0.0.0.0`, any LAN host can call the models directly, bypassing the app.

### G12. MCP for local models

- Transports are stdio ("Clients SHOULD support stdio whenever possible") and Streamable HTTP, which replaces the 2024-11-05 HTTP+SSE transport. Spec version 2025-11-25 requires the `MCP-Protocol-Version` header ([transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)).
- Local models never speak MCP themselves. The app is the MCP *client*: it converts MCP tool schemas into the backend's `tools` format, runs the calls, and routes results back.
- LM Studio also offers built-in MCP ([dev docs](https://lmstudio.ai/docs/developer)), but v1 should own MCP itself so that approvals and logging stay in one place.

---

## 4. Design recommendations for v1

### 4.1 Stack and repo layout
- **TypeScript everywhere. Node 24 server. One web UI (Vite + a UI framework of choice). Electron for desktop.**
- Why Electron over Tauri, given the engineering principles:
  - The backend is Node. Electron runs it unchanged in a `utilityProcess`, and the same build artifact runs standalone in web mode.
  - Tauri adds a Rust toolchain and a sidecar packaging step (pkg, or SEA, which is still in active development and CommonJS-only) that the principles do not need.
  - Dependency minimalism: Electron is one permissive (MIT) dependency, against Rust crates plus a packager.
  - Revisit Tauri only if installer size becomes a requirement.
- Repo layout (pnpm/npm workspaces monorepo):
  ```
  packages/
    core/        # domain: task/delegation state machines, agent loop, Zod schemas, ports (ModelProvider, ToolRunner, Store)
    providers/   # adapters: ollama, llamacpp, lmstudio, openai-compatible (vLLM/others) + typed registry
    tools/       # built-in tools (fs read/write, shell, MCP client), each with Zod I/O + mutating flag
    server/      # HTTP + WebSocket API (node:http or a minimal router), auth, origin checks, SQLite store
    web/         # UI (talks only to server over HTTP/WS, schemas shared from core)
  apps/
    desktop/     # Electron main: spawns server via utilityProcess, tray, hotkey, notifications, updater
    cli-server/  # `node dist/server.js` entry for web mode
  ```

### 4.2 Provider abstraction (ports and adapters, typed registry, no switch ladders)
- **Port:** `ModelProvider` with:
  - `detect(signal)`
  - `listModels(signal)`
  - `capabilities(model)`, returning `{tools, thinking, vision, structuredOutput:'json_schema'|'grammar'|'none', ctxControl:boolean, loadUnload:boolean, vramIntrospection:boolean, streamingToolDeltas:'whole'|'fragments'}`
  - `chat(req, signal): AsyncIterable<ChatEvent>`
  - optional `load` / `unload` / `loaded()`
- **Registry:** `const providers = { ollama: ollamaAdapter, llamacpp: ..., lmstudio: ..., openaiCompat: ... } satisfies Record<ProviderId, ProviderFactory>`. Dispatch is a lookup in that map, and capability flags (not provider names) drive the app's behaviour.
- **Ollama adapter uses native `/api/chat`**, because it needs `num_ctx`, `keep_alive`, `think`, and schema `format`. The others use `/v1/chat/completions` plus their native management endpoints.
- **One normalized `ChatEvent` stream:** `text | thinking | toolCall(complete) | usage | done(reason)`. A shared accumulator assembles fragmented tool-call deltas by `index`, then **validates the arguments with the tool's Zod schema** before anything runs.
- Every backend response passes a Zod parse at the adapter boundary. Unknown fields are allowed (`.passthrough()`), because some fields are version-specific: for example, `/api/ps` `context_length`.

### 4.3 Concurrency for 24 GB with the installed models (based on the [LOCAL] measurements)
- **One resident model at a time.** The 27B at 32K (about 20 GB real) plus the 8B do not fit together; loading one evicts the other [LOCAL].
- Default roles: **`qwen3.8:27b` plays both orchestrator and worker** (distinct prompts and settings; no swap cost). `qwen3:8b` is a "fast mode" the user picks for chat or simple tasks, or a fallback. Accept a swap of about 4–9 s and show it in the UI.
- Recommended Ollama env (user-level; restart Ollama after setting):
  - `OLLAMA_HOST=127.0.0.1:11434` (fixes the current 0.0.0.0 exposure).
  - `OLLAMA_NUM_PARALLEL=1`, `OLLAMA_MAX_LOADED_MODELS=1`.
  - `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`.
  - `OLLAMA_GPU_OVERHEAD=1073741824` (1 GiB; [SC] p.19 suggests 2 GiB, which is tight with the 27B).
  - `OLLAMA_KEEP_ALIVE=15m`. This is longer than [SC]'s 2m on purpose, to avoid swapping during a session. The app sends `keep_alive` per request anyway.
- **The app owns the scheduler.** A per-backend FIFO queue with concurrency = 1 (configurable, which also covers the case where `NUM_PARALLEL` is raised later), so Ollama's internal queue is never relied on.
  - Always send `num_ctx` explicitly: 32768 for the 27B, and 8192–16384 for the 8B. Never use the implicit default.
  - Before loading, check model size + KV estimate (from `/api/show`) + ~3 GB against `nvidia-smi` free memory, to avoid the Windows shared-memory spill ([SC] p.11). Also recommend the user set "Prefer No Sysmem Fallback" for the Ollama runner ([SC] p.13).
- Per-call settings:
  - `think:false` for routing, extraction, and formatting.
  - `think:true` only for planning, with `num_predict` caps (planner ~6K, workers ~2–4K).
  - `min_p` 0.1 where the backend supports it ([MI] p.12).

### 4.4 Delegation architecture
- **Explicit state machines** (discriminated unions plus a transition table, all Zod-validated):
  - Task: `draft → planning → awaiting_plan_approval → running → (awaiting_tool_approval ↔ running) → verifying → done | failed | cancelled`.
  - Subtask: `queued → running → blocked_on_approval → succeeded | failed | cancelled | timed_out`.
- **Orchestrator pass:**
  1. The planner emits a `Plan` JSON: subtasks, each with a goal, allowed tool names (≤5–10, per [MS] p.26), acceptance check, and token budget.
  2. It does this with `format` set to the Zod-derived JSON Schema, **no tools in that call**, and the reasoning field placed first ([MI] p.13; [MS] p.18).
  3. The user approves or edits the plan.
- **Worker loop:**
  - One subtask per call and a fresh minimal context (≤16K tokens; [MI] p.13).
  - Tools on, schema off. Then a separate final formatting pass with schema on and tools off (two-pass, [MS] p.27).
  - Caps: **max 8 tool iterations, max ~20K generated tokens, wall-clock timeout per call (e.g. 120 s) and per subtask (10 min)**, all wired to one `AbortController` tree (task → subtask → request → tool process).
- **Verification:** deterministic checks first (schema, file exists, tests or command exit code). Never rely on the model reviewing itself ([MI] p.2, p.15). On failure, at most one retry with the verifier's error text fed back, then escalate to the user.
- **Cancellation:** a Stop button aborts the whole tree. For Ollama, aborting the fetch stops generation [LOCAL]. Tool child processes get killed through `AbortSignal` on `spawn`.

### 4.5 Tool safety boundaries
- Each tool is defined as `{name, description, input: ZodSchema, output: ZodSchema, mutating: boolean, timeoutMs}`.
- **Every `mutating:true` call blocks on human confirmation**, showing the exact diff, command line, or URL. There is no global "auto-approve" in v1.
- Filesystem access is limited to user-chosen workspace roots, checked with `realpath` after resolving. Deny paths outside the roots, junctions or symlinks that resolve out of them, and device paths.
- Shell commands run through `spawn(cmd, argv, {shell:false, cwd: workspace, env: scrubbed, signal, timeout})`. Output is truncated before it goes back to the model.
- Network tools are off by default. Block 169.254.169.254 and the private ranges unless explicitly allowed ([MS] p.27).
- Tool output is untrusted (prompt injection): wrap it as data, never let it change the tool allowlist ([MS] p.14 on OWASP LLM01/LLM03).
- MCP servers are spawned over stdio and subject to the same approval gate. Their tool schemas are re-validated with Zod.

### 4.6 Server, web mode, and desktop mode
- **Desktop:** Electron main → `utilityProcess.fork(server.js)` with `127.0.0.1` and an ephemeral port. The renderer gets the URL plus a per-launch random token over a validated IPC channel. Follow the Electron security checklist (contextIsolation, sandbox, CSP, no nodeIntegration, validate IPC sender).
- **Web:** `node server.js` binds **127.0.0.1 by default**. LAN mode is an explicit opt-in flag that requires:
  - a bearer token (generated, shown once, stored hashed),
  - a strict `Origin` allowlist with 403 otherwise (DNS rebinding),
  - no wildcard CORS,
  - and ideally TLS or a reverse proxy.
- WebSocket upgrades check the same token and Origin. Every HTTP and WS message is Zod-parsed.
- Desktop-only features worth doing in v1: tray icon with queue/status, native notification when a task needs approval or finishes, and a global hotkey to open quick chat. Native file dialogs pick workspace roots. Auto-update can come later.

### 4.7 Persistence and observability
- **SQLite in WAL mode** (`PRAGMA journal_mode=WAL; foreign_keys=ON`), with numbered SQL migrations kept in the repo and applied at startup.
- Tables: conversations, messages, tasks, subtasks, tool_calls (including approval decision and approver), events (an append-only state-transition log).
- Every persisted JSON column is validated with Zod when read.
- **Driver:** prefer `node:sqlite` (zero dependencies, Release Candidate in Node 24.15+), behind a small `Store` port so better-sqlite3 (MIT) can be swapped in if Electron's bundled Node lacks `node:sqlite` or the API changes.
- **Logging:** structured JSON logs with a `correlationId` per task, propagated into subtask, request, and tool-call logs. Record backend, model, num_ctx, token counts, `load_duration`, and abort reasons. Never log tool secrets.

### 4.8 Open items to verify before or during the build
1. Whether `node:sqlite` is available in the Electron version you pick (it depends on Electron's bundled Node).
2. llama-server and LM Studio behaviour on HTTP client disconnect (does generation stop?).
3. 27B fit at 64K with `q8_0` KV and `NUM_PARALLEL=2`. Measure with `nvidia-smi`, not `/api/ps`.
4. llama-server's current default port (the README now says 9931; older builds used 8080).
5. Ollama's FAQ (4096 default context) and the context-length doc (VRAM tiers) disagree; the reference machine got 32K. Always send `num_ctx`.
6. Benchmark figures in the PDFs (for example Qwen3.8-27B scores) come from secondary blog sources cited in their bibliographies. Confirm them on a small golden set of your own tasks ([MS] p.27) rather than trusting them outright.
