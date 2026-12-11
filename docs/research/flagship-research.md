# Clockwork Orchestrator: flagship research (late 2026)

Date: 2026-12-11. This builds on [`design-research.md`](design-research.md), which holds the v1 gap research, and does not repeat it.

The question: **what counts as the high standard for local-AI work in late 2026, and which concrete changes would bring this app up to it?**

Ground rules:
- Each recommendation is tied to the code as it stands today (file paths below) and to primary sources: official docs, GitHub source and release notes, arXiv abstracts and lab model cards.
- **Unverified** marks a claim that could not be confirmed at its source.
- Many sources are recent (Ollama 0.40.x, MCP `2026-07-28`, OWASP 2026 lists, the OpenTelemetry GenAI repo split). They move quickly, so treat version-specific statements as dated 2026-12-11.

Reference target: Windows 11, 24 GB RTX-class laptop GPU, Ollama 0.40.x, Node 24, no Python.

---

## 1. Executive summary: top recommendations by impact and effort

| # | Recommendation | Impact | Effort | Section |
|---|---|---|---|---|
| 1 | **Malformed tool calls become tool errors the model can fix, not run-ending exceptions.** Today invalid tool-call JSON throws in the provider and fails the whole step. | High | S | 2.4 |
| 2 | **Per-model "Movement Profiles"**: sampling and chat-convention settings for each model family, from its model card. Today every call sends `min_p 0.1` and no temperature, top-p, top-k or presence penalty. Current Qwen cards say `min_p 0`. | High | S–M | 3.2 |
| 3 | **A golden-set Regression Bench with stored results.** Grows the 6 fixed Lab cases into user-pinned cases from real runs, scored by deterministic graders and tracked per model, quant and profile. | High | M | 5.1 |
| 4 | **Role-split cascade (fast worker, then escalate to the large model).** Batched to minimise model swaps; escalates on a failed check or low logprob confidence. Today one model plans and executes everything. | High | M | 2.1 |
| 5 | **Backend-aware schema compiler and prefix-stable prompts.** Lints planner and report schemas against llama.cpp's GBNF limits (the `AcceptanceCheck` union is exactly the shape it handles badly). Orders prompts so prompt-cache reuse works. | Med–High | S–M | 2.3, 2.6 |
| 6 | **Engine launch presets for llama.cpp**: `--spec-type ngram-mod` (draft-free speculative decoding for code edits), `/v1/rerank`, LoRA hot-swap and slot save/restore. | Med–High | M | 2.6, 4.x |
| 7 | **A reranker stage in RAG**: a small local reranker (Qwen3-Reranker-0.6B class) between RRF fusion and the CRAG gate, via llama.cpp `/v1/rerank`. Shorter embedding vectors via `dimensions`. | Med | M | 4.4 |
| 8 | **OpenTelemetry GenAI spans, optional and with no content by default**, mapped from the receipts and task tree. Uses the new `semantic-conventions-genai` v0.1.0 names. | Med | M | 5.2 |
| 9 | **MCP `2026-07-28` (stateless) support, plus supply-chain pinning of MCP servers**: fingerprint tool lists and descriptions and alert on change. | Med | M | 5.3 |
| 10 | **Prompt optimisation on the golden set, implemented in TypeScript** (error-taxonomy-guided and GEPA-style reflective edits). Per-model prompt profiles are proposed and accepted only when the Bench shows a gain. | Med–High | L | 3.4 |

S = days, M = 1–2 weeks, L = more than 2 weeks for one developer.

---

## 2. Delegation and orchestration with small local models

### 2.0 How it works today

- **Delegation.** [`packages/server/src/delegation.ts`](../../packages/server/src/delegation.ts) runs plan, approve, execute.
  - The plan is drafted under a JSON schema (`format: planJsonSchema()`, `think: true`, 6,144-token cap). It is validated with Zod, then `sanitizePlan`, with one retry.
  - Steps run strictly in sequence. Each step allows ≤ 8 tool iterations (`MAX_TOOL_ITERATIONS`), runs tools-on with no schema, then a separate report pass with a schema and no tools.
  - After that comes a deterministic `verify()` (`file_exists`, `file_contains`, `json_valid`, `command`) and at most 2 attempts.
- **One model does everything.** The `task.model` used for planning is the same model for every worker and report call (`complete()` always uses `task.model`).
- **Scheduler.** [`scheduler.ts`](../../packages/server/src/scheduler.ts) is one FIFO per backend with concurrency 1 ([ADR-0005](../adr/0005-app-owned-engine-scheduler.md)). The launcher pins `OLLAMA_NUM_PARALLEL=1` and `OLLAMA_MAX_LOADED_MODELS=1` ([`engine-host.ts`](../../packages/server/src/engine-host.ts)).
- **Tool-call assembly.** This happens in [`packages/providers/src/tool-calls.ts`](../../packages/providers/src/tool-calls.ts). `parseArguments` **throws** `engine_error` on invalid JSON, and that exception ends the subtask attempt.

### 2.1 Routing and cascades between small and large local models

**The standard.**
- Cascades and routers are the accepted way to cut cost while keeping quality:
  - **FrugalGPT** matches the best single model at up to 98% lower cost ([2305.05176](https://arxiv.org/abs/2305.05176)).
  - **RouteLLM** cuts cost by more than 2× with no quality loss, and its routers still work when the model pair is swapped ([2406.18665](https://arxiv.org/abs/2406.18665)).
  - **AutoMix** has the small model check its own answer with a few-shot prompt, then a router decides whether to escalate: over 50% cheaper at comparable quality ([2310.12963](https://arxiv.org/abs/2310.12963)).
- 2026 work moves the decision to each step of an agent run:
  - **R2V Agent** escalates per step: HumanEval+ 94.3% with 0.6% escalation, and TextWorld 64.6% → 98.2% ([2605.16604](https://arxiv.org/abs/2605.16604)).
  - **LLM Shepherding** asks the large model only for a short "hint" prefix (10–30% of an answer), cutting cost 42–94% ([2601.22132](https://arxiv.org/abs/2601.22132)).
  - **Conformal Cascade** escalates unless the conformal set is a single answer. This gives a distribution-free accuracy bound, but only for multiple-choice tasks so far ([2607.25018](https://arxiv.org/abs/2607.25018)).
- Coding agents productise the split:
  - Aider's *architect/editor* modes: one model proposes, a separate `--editor-model` edits ([aider modes](https://aider.chat/docs/usage/modes.html)).
  - Cline's Plan/Act modes take a different model per mode ([Cline](https://docs.cline.bot/features/plan-and-act)).
- **Local constraint.** Only one useful model is resident on 24 GB, and a swap costs about 4–9 s (design-research G2). Escalating at the token level is therefore out. Escalating at the *step* level, batched, is affordable.

**Gap.** There are no roles. The planner's large model also does trivial `fs_read` steps, or a small model plans badly. Nothing escalates after a failed check: the retry uses the same model with feedback.

**Proposal: Gear Train roles.**
- **`packages/core/src/delegation.ts`.** Add `ModelRoles = { planner, worker, escalation }`, each `{provider, model}`, stored on `Task`. Add an `escalated: boolean` and an `escalationReason` to `Subtask`.
- **`delegation.ts` schedule.**
  1. Planner (large) → plan approval.
  2. Run all steps on the **worker** (fast: an 8B, or a MoE with about 3B active).
  3. Any step that fails its deterministic check twice, reports `blocked`, or hits the iteration cap is queued for **escalation**.
  4. Escalated steps then run together on the large model, so the swap happens once rather than per step.
  - Read-only steps with no dependents can be reordered for batching. Mutating steps keep plan order, with a `dependsOn` field (section 2.5).
- **Confidence signal (optional).**
  - Ollama now returns `logprobs` / `top_logprobs` on `/api/chat`, but only in the **non-streaming** response ([docs.ollama.com/api/chat](https://docs.ollama.com/api/chat)). The version that added it is unverified.
  - llama.cpp returns `n_probs` ([server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
  - Use the mean token logprob of the worker's *final summary* only as a secondary trigger. The primary trigger stays the extrinsic check, because intrinsic self-assessment is unreliable ([2310.01798](https://arxiv.org/abs/2310.01798)).
  - Record calibration: logprob versus check pass rate, per model (section 6, "Regulator").
- **Hint mode (Shepherding-lite).** On escalation, ask the large model for a ≤ 200-token plan or hint for the failing step, then hand it back to the worker with that hint. If that fails too, the large model runs the step itself. Measure both arms in the Bench before making this the default.
- **Tests.**
  - `delegation.test.ts` with two models on the existing fake Ollama HTTP server. The fake answers by `model` name; the worker model returns a reply that fails the check twice, and the escalation model succeeds.
  - Assert the order of model loads: one swap, not one per step.
  - Assert the subtask records `escalated=true` and the receipt or summary says why.

### 2.2 Decomposition, plan shape and loop failure modes

**The standard.**
- **Plan first, then execute.** ReWOO gives 5× token efficiency and +4% on HotpotQA, and the planner can be distilled into a smaller model ([2305.18323](https://arxiv.org/abs/2305.18323)).
- **Fixed pipelines beat open-ended agents on cost.** Agentless's localize → repair → validate pipeline reached 32% on SWE-bench Lite at $0.70 per issue ([2407.01489](https://arxiv.org/abs/2407.01489)).
- **Interface design matters as much as the model.** The SWE-agent ACI paper shows this ([2405.15793](https://arxiv.org/abs/2405.15793)).
- **Multi-agent failure taxonomy.** MAST (1,600+ traces) finds 14 failure modes in three groups: specification and system design, inter-agent misalignment, and *task verification*. Multi-agent setups often gain little on benchmarks ([2503.13657](https://arxiv.org/abs/2503.13657)).
- **Small models struggle with multi-step instructions.** MinionS restores 97.9% of quality by having a stronger model split work into short-chunk subtasks ([2502.15964](https://arxiv.org/abs/2502.15964)).

**Where the app stands.** It already follows most of this: single-action steps, a validated JSON plan, deterministic checks, short loops, Re-Plan. The remaining gaps come from MAST's *verification* category:
- `check.kind: "none"` is allowed for analysis steps, so they are never verified.
- `file_contains` passes when the needle appears anywhere, including in text that was already there before the step.

**Proposal.**
1. **Stronger checks** in `packages/core/src/delegation.ts` `AcceptanceCheck`:
   - `file_changed` (compare against the pre-mutation snapshot that `capturePreMutationSnapshot` already records).
   - `diff_contains` (the needle must be in the *new* lines).
   - `answer_matches` (a regex over the step summary, for analysis steps).
   - Make `file_contains` fail when the needle was already present before the run. The snapshot data already exists in `task_snapshots`.
2. **Loop-health guard** in `runSubtask`: stop early when the same tool and arguments repeat 3 times (today only *denied* actions are tracked), or when an `fs_read` returns no new bytes. Report it as `stuck`, which feeds escalation (2.1).
3. **Context hygiene for small models.** `earlier` summaries grow linearly. Cap them at the last 3 and summarise older ones into a single line, matching the ledger approach in `rag.ts` (`buildEpisodicLedger`).
4. **Tests:** the fake engine emits a repeating tool call, and the test asserts the step ends as stuck after 3 repeats, not 8. A snapshot-aware `file_contains` test covers a needle that was already present.

### 2.3 Structured output and grammar-constrained decoding

**The standard.**
- **Ollama** takes `format: <JSON Schema>`. Its docs advise putting the schema in the prompt as well, and using temperature 0 ([structured outputs](https://docs.ollama.com/capabilities/structured-outputs)).
- **llama.cpp** takes `grammar` (GBNF) or `json_schema` per request. The schema constrains output only and is **not added to the prompt**.
  - Unsupported JSON Schema features are **silently skipped**.
  - Known limits: you can't mix `properties` with `anyOf`/`oneOf`; nested `$ref` is broken; `min`/`max` apply to integers only; `pattern` needs `^…$`; `x? x? …` repetition can be extremely slow ([grammars README](https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md)).
- **Engines differ widely in schema coverage** (JSONSchemaBench, [2501.10868](https://arxiv.org/abs/2501.10868)). vLLM uses xgrammar or guidance ([vLLM structured outputs](https://docs.vllm.ai/en/latest/features/structured_outputs/)).
- **Does constraining hurt reasoning?** The evidence is mixed but converging:
  - "Let Me Speak Freely?" reports drops under strict formats ([2408.02442](https://arxiv.org/abs/2408.02442)).
  - A rebuttal on the .txt blog (not peer-reviewed) attributes the drop to prompt mismatch and finds structured output slightly *better* ([blog](https://blog.dottxt.ai/say-what-you-mean.html)).
  - CRANE shows that grammars which allow reasoning first recover up to +10 points ([2502.09061](https://arxiv.org/abs/2502.09061)).
  - "Thinking Before Constraining" switches to constrained decoding after a trigger, for up to +27% ([2601.07525](https://arxiv.org/abs/2601.07525)).
  - The app's "reasoning key first" plus two-pass design already fits this.

**Gap.**
- `planJsonSchema()` comes from `z.toJSONSchema(Plan)`. The `AcceptanceCheck` member is a discriminated union, which becomes `anyOf` of objects with `properties`: the exact shape llama.cpp documents as unsupported.
- [`openai-compat.ts`](../../packages/providers/src/openai-compat.ts) sends it as `response_format.json_schema` with `strict: true`. On llama.cpp the check variants may be silently unconstrained, so the plan relies on the Zod retry alone.
- **Unverified on this machine:** whether llama.cpp's current converter handles this union. Its README says no.

**Proposal: schema compiler.**
- New `packages/core/src/schema-compat.ts`:
  - `lintSchemaFor(backend, schema)` reports the unsupported constructs for each backend (rules come from the grammars README).
  - `flattenForGrammar(schema)` rewrites a discriminated union into one object with an enum `kind` and optional fields. The Zod parse stays authoritative afterwards.
- Add `grammarDialect: "ollama" | "llamacpp-gbnf" | "xgrammar"` to `Capabilities` in `registry.ts`. Pick the flattened schema for llama.cpp.
- Also add the compact schema to the planner prompt (the Ollama guidance), and send `temperature: 0` on the report pass.
- **Tests:**
  - Pure unit tests over `lintSchemaFor` and `flattenForGrammar` with the real `Plan` and `SubtaskReport` schemas.
  - A fake llama.cpp HTTP server asserts that the received `response_format` contains no `anyOf` mixed with `properties`.

### 2.4 Tool-calling reliability for small models

**The standard.**
- **BFCL** scores serial, parallel, multi-turn and agentic tool calls by AST matching (ICML 2025, [PMLR](https://proceedings.mlr.press/v267/patil25a.html); [leaderboard](https://gorilla.cs.berkeley.edu/leaderboard.html)).
- **Small models are weak tool learners on their own.** Splitting planner, caller and summariser roles helps ([2401.07324](https://arxiv.org/abs/2401.07324)).
- **Show fewer tools.** AnythingLLM's "Intelligent Tool Selection" sends only relevant tools, "saving up to 80%" of tokens, "especially useful for local models" ([docs](https://docs.anythingllm.com/agent/intelligent-tool-selection)).
- **MCP 2025-11-25** says *input validation errors should be returned as tool execution errors*, so the model can correct itself ([changelog](https://modelcontextprotocol.io/specification/2025-11-25/changelog)).
- **Ollama 0.40.17** keeps JSON-schema keywords in tool definitions that it doesn't model ([releases](https://github.com/ollama/ollama/releases)).

**Gap.**
- **Built-in tools are already handled well.** Zod argument errors go back to the model as text (`executeTool`).
- **The weak spot is malformed JSON in an OpenAI-compatible stream.** `ToolCallAccumulator.finish()` → `parseArguments` throws, `complete()` rejects, and the whole step attempt is lost. This is the most common small-model failure.
- **MCP routing** (`routeMcpToolsForGoal` in [`mcp.ts`](../../packages/server/src/mcp.ts)) is keyword overlap only. It kicks in above 12 tools and caps the list at 6.

**Proposal.**
1. **Repair instead of throwing** (`packages/providers/src/tool-calls.ts`). On a JSON parse failure:
   - Try a lenient repair: strip code fences, fix trailing commas, close an unbalanced brace once.
   - If it still fails, emit a new `ChatEvent` `{type:"toolCallInvalid", name, raw, error}` instead of throwing.
   - `runSubtask` turns that into a `role:"tool"` error message ("arguments were not valid JSON: …; resend the call") that counts against the iteration cap.
2. **Embedding-based tool routing.** When an embedder is present (`rag.ts` already finds one), rank MCP tools by cosine similarity between goal and description, blended with today's keyword score using RRF. Keep keyword-only as the fallback.
3. **Parallel tool calls.** Ollama supports them ("send all tool responses back", [tool calling](https://docs.ollama.com/capabilities/tool-calling)). The loop already iterates over `reply.toolCalls`; add a test that keeps the order of mixed gated and ungated calls.
4. **Tests:**
   - A fake OpenAI-compatible server streams `arguments` fragments that form invalid JSON. Assert the step continues and the second, valid call runs.
   - A unit test for the repair function, with mutation-killing cases (valid JSON unchanged, two unbalanced braces rejected).

### 2.5 Parallel sub-agents under one GPU's VRAM budget

**The standard.**
- **llama.cpp:** `-np` (auto by default) with `--kv-unified` (one shared KV buffer, on by default when slots are auto) and `--kv-unified-per-slot`. Continuous batching across slots ([server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
- **Ollama:** `OLLAMA_NUM_PARALLEL` "more parallel requests require more memory" ([FAQ](https://docs.ollama.com/faq)). 0.40.15 lets recurrent and vision GGUF models serve several requests ([releases](https://github.com/ollama/ollama/releases)).
- **MinionS** gets its quality from *parallel* short-chunk local subtasks ([2502.15964](https://arxiv.org/abs/2502.15964)).

**Where the app stands.** It is deliberately serial (ADR-0005). That is correct for mutating steps and wasteful for independent read-only analysis, such as "summarise each of these 6 files".

**Proposal: "Parallel benches", read-only only.**
- Add an optional `dependsOn: number[]` to `PlannedSubtask`.
- Steps that are read-only (all tools `mutating: false`) with satisfied dependencies may run concurrently, up to `slots`. `slots` comes from the VRAM Shield: free VRAM after weights ÷ the KV per slot at the worker's `numCtx`, computed with the existing `computeKvCacheMb` in [`packages/core/src/models.ts`](../../packages/core/src/models.ts).
- On llama.cpp, set `-np` when launching. On Ollama this needs `NUM_PARALLEL > 1` and a restart, so offer it as a Shield preset rather than changing it automatically.
- The scheduler gains per-provider `concurrency` (the constructor already takes it).
- Mutating steps and gates stay serial.
- **Tests:**
  - A scheduler test with concurrency 2 checks that two jobs overlap and a third queues.
  - A delegation test with a fake engine that records concurrent in-flight requests checks that only read-only steps overlap.

### 2.6 KV-cache reuse and prefix caching

**The standard.**
- **llama.cpp**
  - `cache_prompt` is on by default ("re-use KV cache from a previous request if possible"). `--cache-reuse N` enables reuse through KV shifting.
  - Slot save and restore go through `POST /slots/{id}?action=save|restore` with `--slot-save-path` ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
- **vLLM:** automatic prefix caching ([docs](https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/)).
- **Ollama:** caches conversation state on MLX ([FAQ](https://docs.ollama.com/faq)). 0.40.22 (pre-release) persists inactive conversation caches ([releases](https://github.com/ollama/ollama/releases)). Reuse behaviour for the GGUF/CUDA runner is not documented (**unverified**).

**Gap.** Prefix reuse only works if the prompt prefix is byte-identical between calls.
- Inside a step this is mostly true: the messages are append-only.
- Across steps the system prompt differs: `instinctLine` is chosen per step, and the tool list varies. The user message also mixes the stable overall task with the step.

**Proposal.**
- **Prefix-stable layout**, applied to `runSubtask` and the planner:
  1. A fixed system preamble, the same for every step of a task.
  2. The tool catalog in a fixed order. Union all step tools in the schema, and enforce the per-step allowlist in `executeTool` (that is already the authority).
  3. Task-level context.
  4. Volatile material last: the step goal, feedback and instincts.
- **Workspace primer on llama.cpp.** Save a slot after the first planner prefill (system + workspace map) and restore it for Re-Plan.
- **Measure, don't assume.** Show `prompt_eval_count` per call in the receipt or bench. A falling prefill count across iterations proves reuse is working.
- **Tests:** a pure test that the system message is byte-identical across steps of one task. A fake llama.cpp server asserts `cache_prompt` is not disabled.

### 2.7 Speculative decoding

**The standard.**
- **The technique** gives 2–3× faster decoding with an identical output distribution ([2211.17192](https://arxiv.org/abs/2211.17192)). EAGLE-3 reaches up to 6.5× ([2503.01840](https://arxiv.org/abs/2503.01840)).
- **llama.cpp** now uses `--spec-type` (`ngram-mod`, `ngram-cache`, `draft-simple` …) and `-md/--spec-draft-model`. The old `--draft-max/--draft-min` flags were **removed** ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
- **LM Studio** recommends a draft about 1B for 7B, 3B for 14B and 7B for 32B models with a shared vocabulary, and warns that a slow draft can make generation *slower* ([docs](https://lmstudio.ai/docs/app/advanced/speculative-decoding)).
- **Ollama** has a `draft_num_predict` Modelfile parameter ([Modelfile](https://docs.ollama.com/modelfile)). Its release notes mention draft decoding only for MLX on Apple silicon. General CUDA support is **unverified**.

**Proposal.**
- **Who gets what.** The app launches llama.cpp, so add a "Fast edits" launch preset with `--spec-type ngram-mod`. N-gram lookup needs no extra VRAM and suits `fs_edit`/`fs_write` turns, which copy long spans of existing code.
- **Draft models** are a Shield-gated option. A 0.6B draft for a 27B main costs about 0.5–1 GB of VRAM, which the 27B at 32K can't spare (design-research G2). Offer it only when the Shield's budget allows.
- **Proof.** Report tokens/s with and without it in the Lab.

---

## 3. Prompt knowledge for small models

### 3.1 What measurably helps or hurts at 1–32B

| Technique | Evidence | Verdict for this app |
|---|---|---|
| Exact chat template, consistent formatting | Formatting-only changes swing few-shot accuracy by up to 76 points on a 13B model ([FormatSpread, 2310.11324](https://arxiv.org/abs/2310.11324)). Template format changes GPT-3.5 results by up to 40% ([2411.10541](https://arxiv.org/abs/2411.10541)) | Keep the engines' native templates (Ollama, llama.cpp `--jinja` on by default). Never hand-roll templates. Freeze the prompt *format* for each profile and test it |
| Put key facts at the start or end | Accuracy is lowest for facts in the middle of the context ([Lost in the Middle, 2307.03172](https://arxiv.org/abs/2307.03172)) | Put RAG passages first and the question last (already done). Put the step goal last in worker prompts (2.6) |
| Keep effective context short | Only half of models claiming 32K+ hold up at 32K ([RULER, 2404.06654](https://arxiv.org/abs/2404.06654)). Reasoning degrades far below the advertised max ([2402.14848](https://arxiv.org/abs/2402.14848)) | Already done (`WORKER_MAX_CTX` 16K, `rulerSafeCtx`). Keep it |
| "Think step by step" on thinking models | Chain-of-thought can hurt on some tasks, by up to −36% ([2410.21333](https://arxiv.org/abs/2410.21333)). Overthinking easy items ([2412.21187](https://arxiv.org/abs/2412.21187)) | Already stripped (`sanitizePromptForThinkingModel`). Keep it |
| Concise reasoning | Chain of Draft matches chain-of-thought at down to 7.6% of the tokens ([2502.18600](https://arxiv.org/abs/2502.18600)). Not shown for small models | Bench-gate before using it widely. `CONCISE_COT_DIRECTIVE` already exists for non-thinking models |
| Self-consistency (vote over N samples) | GSM8K +17.9% ([2203.11171](https://arxiv.org/abs/2203.11171)). Universal self-consistency extends it to free text ([2311.17311](https://arxiv.org/abs/2311.17311)). Coverage scales with samples, but voting plateaus without a verifier ([2407.21787](https://arxiv.org/abs/2407.21787)) | N× latency on one GPU. Use only for **short, extractable answers** (numbers, labels) at Deep effort, with N=3 and an early stop when the first two agree |
| Few-shot vs zero-shot | Many-shot helps a lot, but it was tested on frontier long-context models at linear cost ([2404.11018](https://arxiv.org/abs/2404.11018)). DSPy-compiled demos help small models most: +65% on llama2-13b versus +25% on GPT-3.5 ([2310.03714](https://arxiv.org/abs/2310.03714)) | 1–3 *selected* demos per profile for structured roles (planner, report). No many-shot on 24 GB |
| Prompt compression | LLMLingua-2 compresses 2–5× with a separate encoder model ([2403.12968](https://arxiv.org/abs/2403.12968)) | Rejected for now (section 7). Use extractive trimming (repo map, line-range reads) instead |

### 3.2 Model-family conventions and sampling ("Movement Profiles")

**The standard: the lab model cards** (fetched 2026-12-11).

| Family | Recommended sampling | Prompt conventions |
|---|---|---|
| Qwen3 (8B and similar) | Thinking: T 0.6, top-p 0.95, top-k 20, **min-p 0**, "DO NOT use greedy decoding". Non-thinking: 0.7 / 0.8 / 20 / 0. Presence penalty 0–2 against repetition ([card](https://huggingface.co/Qwen/Qwen3-8B)) | `/think` and `/no_think` soft switches |
| Qwen3.5-27B | Thinking: T 1.0, presence 1.5 (coding: T 0.6, presence 0). Non-thinking: 0.7 / 0.8 / 20 / 0, presence 1.5 ([card](https://huggingface.co/Qwen/Qwen3.5-27B)) | No `/think` switches |
| Qwen3.8-27B (the catalog flagship) | Thinking: 1.0 / 0.95 / 20 / 0, presence 0. Instruct: 0.7 / 0.8 / 20 / 0, presence 1.5 ([card](https://huggingface.co/Qwen/Qwen3.8-27B)) | `reasoning_effort` `low` / `medium` / `xhigh` (default `xhigh`). `preserve_thinking` on by default |
| Gemma 1–3 | Gemma 3 values unverified (gated card) | **No system role.** Put system text in the first user turn ([Gemma formatting](https://gemma.ai/get-started/prompt-formatting/)) |
| Gemma 4-31B-it | T 1.0, top-p 0.95, top-k 64 ([card](https://huggingface.co/google/gemma-4-31B-it)) | Native system role. Thinking on via `<\|think\|>` at the start of the system prompt. Do not replay earlier thoughts, except on tool-call turns |
| Mistral Small 3.2 | **T 0.15** ([card](https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506)) | Use the supplied system prompt |
| gpt-oss-20b | T 1.0, top-p 1.0 ([repo](https://github.com/openai/gpt-oss)) | Harmony format. Effort set in the system prompt ("Reasoning: high") ([card](https://huggingface.co/openai/gpt-oss-20b)) |
| DeepSeek-R1 distills | T 0.6 (0.5–0.7), top-p 0.95 ([card](https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B)) | **No system prompt.** Start the reply with `<think>\n`. Ask for maths answers in `\boxed{}` |
| Phi-4-reasoning | T 0.8, top-k 50, top-p 0.95 ([card](https://huggingface.co/microsoft/Phi-4-reasoning)) | "Always use" the provided system prompt |

**Gap.**
- `chat.ts`, `delegation.ts` and `bench.ts` send a global `MIN_P = 0.1` and no temperature, top-p, top-k or presence penalty. The `ChatRequest` type has only `temperature` and `minP` ([`schemas.ts`](../../packages/core/src/schemas.ts)).
- On Ollama, unspecified options fall back to the model's Modelfile defaults ([Modelfile PARAMETER](https://docs.ollama.com/modelfile)). Whether request `options` override them is not stated in the docs (**unverified**, though widely relied on). So the app leaves the base sampler to whoever packaged the model, and overrides `min_p` against the current Qwen cards.
- **OpenAI-compatible backends.** Ollama's `/v1` endpoint keeps the model's sampler defaults for temperature and top_p ([Ollama 0.40.14 release notes](https://github.com/ollama/ollama/releases)). For llama-server, no defaults beyond its built-in ones were confirmed (**unverified**).
- **System messages.** Every caller adds a `role:"system"` message. That conflicts with the DeepSeek-R1 distill card ("avoid adding a system prompt") and with Gemma 1–3, which have no system role. It is fine for Gemma 4.

**Proposal: Movement Profiles.**
- **`packages/core/src/profiles.ts`** holds data, not code branches. It is a Zod-validated table keyed by family pattern, with one profile per role mode (`thinking`, `instruct`):
  - `{temperature, topP, topK, minP, presencePenalty, systemRole: "native" | "fold_into_user" | "omit", thinkControl: "think_param" | "reasoning_effort" | "system_tag" | "none", stopReplayingThoughts: boolean}`
- Resolve the family from `/api/show` (`details.family`, architecture) or the model id. An unknown family uses the "engine default": send nothing, rather than a wrong value.
- **Request plumbing.** Extend `ChatRequest` with `topP`, `topK` and `presencePenalty`. Map them in `buildOllamaChatBody` (`options.top_p`, `top_k`, `presence_penalty`) and in `buildOpenAiChatBody`.
- **Role overrides on top of the profile.**
  - The planner and report passes use the profile's low-temperature variant. Ollama's structured-output docs recommend temperature 0.
  - Never use greedy decoding on Qwen thinking modes; floor the temperature at 0.6.
- **Show it.** Display the active profile in the receipt (`receipt.profile = "qwen3.8/thinking@v1"`), and let users override per model, as LM Studio does with per-model defaults and shareable presets ([per-model](https://lmstudio.ai/docs/app/advanced/per-model), [presets](https://lmstudio.ai/docs/app/presets)).
- **Tests:**
  - Pure tests in `packages/core` for family resolution and message rewriting: system folded into the user turn for Gemma 3, dropped for R1.
  - Provider tests on the fake Ollama server assert the exact `options` sent.
  - A mutation-killing case: an unknown family sends no sampler keys.

### 3.3 Per-model prompt profiles, few-shot banks and context budgets

- **Fixed demos.** Add 1–3 curated examples to each role's profile:
  - planner: a good plan for a 3-step edit task;
  - report: one completed and one blocked example.
  - Picked by the optimiser (3.4), not by hand.
- **Repo-map budget.** Aider's repo map ranks files by dependency graph and trims to `--map-tokens` (1K by default) ([repomap](https://aider.chat/docs/repomap.html)).
  - The Repo Scout (`scoutWorkspace` in `tools.ts`) lists the folder. Upgrade it to rank by references to the goal's terms (FTS5 already indexes symbols in `rag.ts` contextual headers).
  - Set a token budget per profile: 1K for 8B, 2K for 27B.

### 3.4 Automatic prompt optimisation in TypeScript

**The standard.**
- **DSPy** compiles pipelines, with bigger gains on small models ([2310.03714](https://arxiv.org/abs/2310.03714)).
- **MIPROv2** jointly optimises instructions and demos: +13% on Llama-3-8B programs ([2406.11695](https://arxiv.org/abs/2406.11695)).
- **GEPA** evolves prompts reflectively, beating MIPROv2 by more than 10% with far fewer rollouts ([2507.19457](https://arxiv.org/abs/2507.19457)).
- **Error-taxonomy-guided optimisation** matches the state of the art with about ⅓ of the tokens ([2602.00997](https://arxiv.org/abs/2602.00997)).
- **TextGrad** feeds text "gradients" back into prompts ([2406.07496](https://arxiv.org/abs/2406.07496)).
- None of these need Python *conceptually*. They are loops of "run the golden set, collect failures, ask a model to propose an edit, keep the edit if the score goes up".

**Proposal: "Horologist" optimiser** (offline, user-triggered).
- **Code:** `packages/server/src/optimizer.ts`.
- **Inputs:** a golden set (5.1), a target role prompt (planner, worker or report), and the profile to tune.
- **Loop**, with budget K (≈ 8–12 candidates):
  1. Run the golden set.
  2. Bucket failures by deterministic grader category: schema-invalid, wrong tool, check failed, timeout. This is the error-taxonomy step.
  3. Ask the *large* local model for one instruction edit or demo swap aimed at the largest bucket.
  4. Re-run.
  5. Keep the edit only if it is better by more than the noise band. Use paired comparison over 3 seeds per case, because of the FormatSpread variance noted in 3.1.
- **Output:** a versioned profile diff the user accepts in the UI. Never applied silently.
- **Cost:** overnight-scale on local hardware. Show an estimate from measured tokens/s before starting.
- **Tests:**
  - Optimiser loop logic against a fake engine whose accuracy depends on whether the prompt contains a marker phrase. The test asserts the optimiser finds and keeps the marker and rejects a no-gain edit.
  - A pure test for the paired-significance helper.

---

## 4. Small and local model craft

### 4.1 Quantization

**The standard.**
- **llama.cpp quantize README** (Llama-3.1-8B):
  - Q4_K_M is 4.89 bpw / 4.58 GiB / 71.9 t/s; Q8_0 is 8.50 bpw / 7.95 GiB / 50.9 t/s.
  - Accuracy is "usually measured" by PPL or KLD, but the page has no quality table.
  - `--imatrix`, plus new `--target-bpw` / `--target-size` options for automatic type mixing.
  - `--allow-requantize` "can severely reduce quality".
  - Source: [quantize README](https://github.com/ggml-org/llama.cpp/blob/master/tools/quantize/README.md); [imatrix README](https://github.com/ggml-org/llama.cpp/blob/master/tools/imatrix/README.md).
- **Comparing GGUF formats:** a 2026 evaluation compares 3–8-bit K-quant and legacy GGUF formats on reasoning, knowledge, instruction following and truthfulness ([2601.14277](https://arxiv.org/abs/2601.14277); per-format numbers are in the body, not checked here).
- **Instruction following suffers first:** quantized models usually beat smaller FP16 models but lose instruction following and hallucination detection first, and small models drop sharply at 4-bit ([2409.11055](https://arxiv.org/abs/2409.11055)).
- **KV cache:**
  - Ollama FAQ: `q8_0` is "approximately 1/2 the memory of f16 with a very small loss in precision", and `q4_0` has a "small-medium loss in precision". It needs flash attention and is global ([FAQ](https://docs.ollama.com/faq)).
  - KIVI shows 2-bit KV *can* work with a per-channel/per-token asymmetric scheme ([2402.02750](https://arxiv.org/abs/2402.02750)). That is not what the GGUF `q4_0` cache type does.
  - llama.cpp: CUDA builds without `GGML_CUDA_FA_ALL_QUANTS` can fall back to slow attention for some K/V type combinations ([issue #24485](https://github.com/ggml-org/llama.cpp/issues/24485)).

**Where the app stands.** It is mostly at the standard: a BPW guardrail warns below 3.8 bpw (`inferModelDiagnostics` in [`models.ts`](../../packages/core/src/models.ts)), and the Shield applies `q8_0` + FA.

**Proposal.**
1. **Role-aware quant advice in the catalog.** Instruction-following and tool roles (`fast_tool`, `coding`) prefer Q5_K_M or Q6_K when VRAM allows, which is consistent with [MS] p.17 and 2409.11055. Generalist chat accepts Q4_K_M.
2. **A "Quant A/B" Bench preset:** the same golden set on two quants of one model, reporting score, tok/s and VRAM, so users choose with their own data.
3. **llama.cpp launcher check:** when `-ctk`/`-ctv` are quantized, measure decode tok/s after launch. If it is below half the f16 baseline, warn about the FA-quant fallback.
4. **Tests:** pure catalog-advice tests. A launcher test with a fake `/health` + `/completion` timing server.

### 4.2 Context length realities

The app already enforces RULER-safe windows. The new fact: OpenHands (2026-05) calls Ollama's 4096 default "way too small" for agents and suggests 22K or more ([OpenHands local LLMs](https://docs.openhands.dev/openhands/usage/llms/local-llms)). That is consistent with the app always sending `num_ctx`. No change needed beyond the per-profile repo-map budgets (3.3).

### 4.3 LoRA, adapters and local fine-tuning

**The standard.**
- **Inference.** llama.cpp serves LoRA adapters with `--lora` / `--lora-scaled`, hot-swaps them via `POST /lora-adapters`, and accepts a per-request `lora: [{id, scale}]` field ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
- **Training without Python.** `llama-finetune` exists but is "very much WIP": FP32 models, about 1B parameters on 24 GB, and LoRA training is not documented ([training README](https://github.com/ggml-org/llama.cpp/blob/master/examples/training/README.md)).
- **The usual training route.** LoRA and QLoRA themselves are well established ([2106.09685](https://arxiv.org/abs/2106.09685), [2305.14314](https://arxiv.org/abs/2305.14314)), but the standard tools for them are Python.

**Proposal.**
- **Inference only.** Add an `adapters` capability to the llama.cpp provider: list adapters, and choose one per role (for example a user-supplied JSON-extraction LoRA for the report pass).
- **Export instead of training.** Training stays out of the app (section 7). The app can **export** the golden set and accepted runs as chat-format JSONL, so users with a Python toolchain can train elsewhere and bring back a GGUF LoRA.
- **Tests:** a fake llama.cpp server asserts the per-request `lora` field is sent.

### 4.4 Embeddings and rerankers for local RAG

**The standard.**
- **Small local models.** The Qwen3 Embedding and Reranker models (0.6B, 4B, 8B; Apache-2.0) lead multilingual MTEB and code retrieval ([2506.05176](https://arxiv.org/abs/2506.05176)). EmbeddingGemma 300M is the strongest model under 500M parameters and stays robust when its embeddings are truncated ([2509.20354](https://arxiv.org/abs/2509.20354)).
- **Engine support.** llama.cpp serves `/v1/rerank` behind `--reranking`. A bidirectional reranker must fit the whole prompt in `--ubatch-size` (default 512) ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)). Ollama has **no official rerank endpoint**; it is still an open request ([issue #4510](https://github.com/ollama/ollama/issues/4510)). Ollama `/api/embed` accepts `dimensions` and `truncate` ([docs](https://docs.ollama.com/api/embed)).
- **Corrective retrieval.** CRAG puts a lightweight evaluator in front of generation ([2401.15884](https://arxiv.org/abs/2401.15884)). The app's gate is a heuristic version of this.

**Gap.** [`rag.ts`](../../packages/server/src/rag.ts) fuses BM25 and dense results with RRF and goes straight to the CRAG gate, with no cross-encoder reranking. `isRerankerModelName` exists in `models.ts` only to *exclude* rerankers from model picks.

**Proposal.**
- **Stage 4.5, an optional reranker.** When a llama.cpp instance with `--reranking` is reachable, rerank the top 20 fused chunks down to 6, and use the reranker score as the CRAG gate input. That replaces the heuristic thresholds with a calibrated [0,1] score.
- **Shorter vectors.** Pass `dimensions` (for example 256) on Ollama embeds for Matryoshka-capable models. That shrinks the vector cache and SQLite rows.
- **Receipts and tests.** Record `rag.reranked: true` and the top score in the receipt. Tests use a fake `/v1/rerank` server whose ordering differs from the RRF ordering, and assert the final citations follow the reranker. Also test the fallback when the reranker is down.

### 4.5 Multimodal

llama.cpp supports `--mmproj` with auto-loading. It is marked experimental, and the `multimodal` capability shows in `/v1/models` ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)). Ollama reports a `vision` capability in `/api/show` (design-research G5).

**Proposal.** Allow image attachments in chat and in `fs_read` of image files, for vision-capable models only. Downscale in the client, and count image tokens in the receipt.

---

## 5. Other flagship-grade qualities

### 5.1 A local eval harness and regression tracking

**The standard.**
- **promptfoo** (Node) has deterministic assertions (`equals`, `contains`, `regex`, `is-json`, `is-valid-function-call`, `javascript`, `latency`) with weights, thresholds and `not-` negation ([docs](https://www.promptfoo.dev/docs/configuration/expected-outputs/)).
- **Inspect AI** structures evals as dataset + solver + scorer ([inspect.aisi.org.uk](https://inspect.aisi.org.uk/); Python).
- **Open WebUI** runs blind arena comparisons with an Elo leaderboard that can be re-ranked by topic ([evaluation](https://docs.openwebui.com/features/analytics/evaluation)).
- **Public leaderboards go stale.** The Aider Polyglot leaderboard was last updated 2025-11-20 ([leaderboard](https://aider.chat/docs/leaderboards/)). LiveBench 2.0 now keeps its scored tasks private ([repo](https://github.com/LiveBench/LiveBench)). That is a reason to measure locally.

**Gap.** [`bench.ts`](../../packages/server/src/bench.ts) has 6 fixed cases, and there is no bench table among the SQLite tables, so results aren't stored or compared over time.

**Proposal: the Regulator Bench.**
- **Schema.** Tables `bench_cases` (user or built-in; `assertions` JSON in a promptfoo-like vocabulary) and `bench_runs` (`model`, `quant`, `profileVersion`, `engineVersion`, `seed`, `scores`, `tokens`, `tok/s`, `swapMs`).
- **"Pin as test case."** One click on any finished task or chat turn snapshots its input, workspace fixture (a copy-on-pin of the files read) and the accepted outcome into a case.
  - The deterministic graders reuse existing code: `verify()` check kinds, `verifyFencedCodeBlocks`, JSON-schema validity and the PAL numeric tolerance.
- **Regression triggers.** When the Radar sees a new engine version, or the user pulls a new quant or edits a profile, offer "re-run golden set". Show the diff against the last run, per case.
- **Blind arena mode.** Compare two models on the user's own prompts with the labels hidden, and keep a local Elo table.
- **Tests:**
  - Store tests for the new tables.
  - A bench-runner test on the fake engine with one passing and one failing case, asserting stored scores and the regression diff.
  - Mutation-killing: a tolerance edge case for the numeric grader.

### 5.2 Observability with the OpenTelemetry GenAI conventions

**The standard** (changed in Nov 2026).
- **Where the conventions live.** GenAI conventions moved out of core semconv (deprecated in v1.42.0) into [`semantic-conventions-genai`](https://github.com/open-telemetry/semantic-conventions-genai). Its first release, **v0.1.0**, came out on 2026-11-21 and is still all *Development* status ([releases](https://github.com/open-telemetry/semantic-conventions-genai/releases)).
- **Spans** ([client-inference](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/client-inference.md), [agent spans](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md), [execute_tool](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/execute-tool.md)):
  - Inference spans are named `{gen_ai.operation.name} {gen_ai.request.model}`, with required `gen_ai.provider.name` (`ollama` is a well-known value).
  - Usage attributes: `gen_ai.usage.input_tokens`, `output_tokens` and `reasoning.output_tokens`.
  - There are `gen_ai.response.time_to_first_chunk` and a `plan` operation.
  - Agent spans: `invoke_agent` / `invoke_workflow`. Tool spans: `execute_tool {gen_ai.tool.name}`.
- **Metrics.** `gen_ai.client.token.usage` **no longer exists**. It is replaced by `gen_ai.client.inference.usage.*` counters and `operation.{input,output}_tokens` histograms ([token metrics](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-token-metrics.md)).
- **Content capture.** Capturing content is **opt-in**. The env var is `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` (`NO_CONTENT` by default) ([spans](https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-spans.md)).

**Gap.** There is no OTel at all. Structured JSON logs with `correlationId` exist ([`log.ts`](../../packages/server/src/log.ts)).

**Proposal.**
- **`packages/server/src/telemetry.ts`.** A minimal OTLP/HTTP JSON exporter using `fetch`. It is off by default; set `CO_OTLP_ENDPOINT`, which must be loopback unless explicitly allowed. This avoids adding the OTel SDK, in line with dependency minimalism.
- **Span tree:** `invoke_workflow` (the task) → `plan` → for each step `invoke_agent.internal` → `chat {model}` + `execute_tool {name}`.
- **Attributes:** receipt fields map to attributes, with the app's extras under a `co.*` namespace (effort, CRAG status, escalation).
- **Content:** honour `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT`. Content is never captured for sensitive workspaces, whatever the setting.
- **Pin the semconv version** in a constant (`GENAI_SEMCONV = "0.1.0"`), because the names are still changing.
- **Tests:** a real HTTP fake OTLP collector asserts span names, required attributes, parent links and the *absence* of content by default.

### 5.3 MCP spec developments

**The standard.**
- **Version.** The current spec is **2026-07-28** ([versioning](https://modelcontextprotocol.io/specification/versioning); [changelog](https://modelcontextprotocol.io/specification/2026-07-28/changelog)). Changes:
  - **stateless:** no `initialize` handshake and no `Mcp-Session-Id`; capabilities travel in `_meta`; servers MUST implement `server/discover`;
  - `resultType` is required on results;
  - multi-round-trip `input_required` replaces server-initiated sampling and elicitation;
  - tasks moved to an extension;
  - Roots, Sampling and Logging are deprecated;
  - `traceparent` can be carried in `_meta`;
  - `tools/list` should be returned in a deterministic order.
- **Annotations.** Tool annotations (`readOnlyHint`, `destructiveHint` and the rest) "MUST" be treated as untrusted unless the server is trusted ([tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)).
- **Security best practices** ([page](https://modelcontextprotocol.io/specification/2026-07-28/basic/security_best_practices)):
  - For local server installs, the client **MUST show the exact command, untruncated, and get explicit approval**, and SHOULD sandbox.
  - Plus guidance on SSRF in OAuth discovery, token passthrough and confused deputy.

**Gap.** [`mcp.ts`](../../packages/server/src/mcp.ts) speaks `2025-11-25` only. All MCP calls are gated, which is good and consistent with untrusted annotations.

**Proposal.**
1. **Version negotiation.**
   - Try `server/discover` (2026-07-28) first, and fall back to `initialize` (2025-11-25).
   - Accept `resultType` and `structuredContent` of any JSON type.
   - Pass `traceparent` in `_meta` when telemetry is on (5.2).
2. **Server pinning (supply chain).**
   - On add, store a fingerprint: command plus argv, the resolved executable hash where feasible, and a hash of the sorted `tools/list` names and descriptions.
   - If a later discovery has a different fingerprint, quarantine the server's tools until the user reviews a diff. This guards against tool-description "rug pulls" (OWASP ASI04, 5.4).
3. **Show the exact command, untruncated**, in the add-server dialog, as the spec MUST requires.
4. **Tests:**
   - The existing fake MCP servers (stdio and HTTP) gain a 2026-07-28 mode. Assert negotiation in both directions.
   - A fake server changes a tool description between discoveries, and the test asserts quarantine.

### 5.4 Privacy and security standards for local agents

**The standard.**
- **OWASP Top 10 for LLM Applications 2026** (published 2026-08-04): LLM01 Prompt Injection, LLM02 Sensitive Information Disclosure, LLM03 Excessive Agency, LLM04 Supply Chain, LLM05 Data and Model Poisoning, LLM06 Unbounded Consumption, LLM07 Misinformation, **LLM08 Hidden Context Exposure** (new), LLM09 Vector and Embedding Weaknesses, LLM10 Improper Output Handling ([2026 list](https://genai.owasp.org/top-10-for-llm-applications-2026/)).
- **OWASP Top 10 for Agentic Applications:** ASI01 Goal Hijack, ASI02 Tool Misuse, ASI03 Identity & Privilege Abuse, ASI04 Agentic Supply Chain, ASI05 Unexpected Code Execution, **ASI06 Memory & Context Poisoning**, ASI07 Inter-Agent Communication, ASI08 Cascading Failures, ASI09 Human-Agent Trust Exploitation, ASI10 Rogue Agents ([announcement](https://genai.owasp.org/2025/12/09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/)).

**Where the app stands.** It is strong on ASI02, ASI05 and LLM03: gates, `runSandboxed`, `path-guard.ts`, sensitive workspaces. Weaker spots:
- **ASI06.** Workspace Instincts and episodic ledgers are persistent memory that steers future runs. Instincts come only from user decisions (`saveInstinct`), which is good, but ledgers are model-written summaries.
- **ASI08.** A wrong step-1 summary flows into every later step's `earlier` context unchecked.
- **LLM08.** Hidden context (system prompts, instincts, the RAG block) isn't shown to the user per turn.

**Proposal.**
1. **Memory provenance.** Every instinct and ledger entry carries its `source`, `createdFromTaskId` and `lastUsedAt`. Add a "Memory" panel to review, disable or delete entries. Ledgers never carry imperative text: strip lines that look like instructions with the same `neutralizeTags` path `rag.ts` uses.
2. **"Show hidden context" toggle** on each receipt: the exact system prompt, instincts and RAG block sent. Local-only; this is a transparency answer to LLM08.
3. **Cascading-failure dampener.** Feed only *verified* step summaries (`check.kind !== "none"`, or a passing `answer_matches`) to later steps as facts. Mark unverified ones "(unverified)" in the prompt.
4. **An OWASP mapping doc** in `docs/adr/` or `SECURITY.md`: a table mapping each 2026 LLM and ASI item to the control in code. Reviewers expect this from flagship agent apps.
5. **Tests:** a ledger-sanitiser unit test with injected instructions. A delegation test asserts unverified summaries are labelled.

### 5.5 Memory

**The standard.**
- **MemGPT** pages context between memory tiers ([2310.08560](https://arxiv.org/abs/2310.08560)).
- **A-MEM** keeps linked notes that evolve over time ([2502.12110](https://arxiv.org/abs/2502.12110)).
- **Mem0** reports +26% over OpenAI memory on LOCOMO with more than 90% fewer tokens ([2504.19413](https://arxiv.org/abs/2504.19413)).
- **Open WebUI** ships user-editable memory ([memory](https://docs.openwebui.com/features/memory/)).

**Where the app stands.** It has per-workspace instincts with relevance selection (`selectRelevantInstincts`, S = 4) and per-conversation ledgers. There is no cross-conversation user memory, which is deliberate for privacy.

**Proposal.** Keep memory **explicit and user-curated**: a "remember this" action on a turn, stored per workspace and retrieved through the existing FTS5 + embedding path. Do not adopt self-editing agent memory (section 7, and ASI06).

### 5.6 UX conventions from leading local-AI apps

What other apps show users, and what this app does or should do:

| Convention | Where it exists | App status and proposal |
|---|---|---|
| Plan vs Act with a different model per mode | [Cline](https://docs.cline.bot/features/plan-and-act), [Aider architect](https://aider.chat/docs/usage/modes.html) | Plan Review exists. Add per-role model pickers (2.1) |
| Split or side-by-side chats to compare models | [Msty](https://docs.msty.ai/), [Open WebUI arena](https://docs.openwebui.com/features/analytics/evaluation) | The Lab A/B is the same model, Raw vs Clockwork. Add a blind model-vs-model arena (5.1) |
| Per-model presets, shareable | [LM Studio presets](https://lmstudio.ai/docs/app/presets) | Movement Profiles with import/export (3.2) |
| Draft-model picker | [LM Studio](https://lmstudio.ai/docs/app/advanced/speculative-decoding) | A llama.cpp launch preset (2.7) |
| MCP deeplink install with the exact command shown | [LM Studio MCP](https://lmstudio.ai/docs/app/mcp), MCP spec | Exact-command dialog and pinning (5.3) |
| Checkpoints before Act | [Cline](https://docs.cline.bot/features/plan-and-act) | Already have snapshots and 1-click Revert |
| Relevant-tool selection | [AnythingLLM](https://docs.anythingllm.com/agent/intelligent-tool-selection) | Upgrade to embedding routing (2.4) |

---

## 6. The Clockwork flavour

Six ideas that fit the clockwork and atelier identity and existing features, each tied to the research above.

1. **Gear Train (role cascade made visible).** The escapement (fast worker) and the mainspring (large model) are separate roles (2.1). In the 3D hall, an escalated step visibly moves from a small bench to the dais model, and the receipt says "Escalated: check failed twice (exit 1)".
   - *Grounding:* step-level escalation (R2V 2605.16604, AutoMix 2310.12963), batched to respect swap cost.
2. **The Regulator (calibration dial).** A watch is regulated by measuring its rate error and adjusting. Track each model's **predicted confidence** (mean logprob of the step summary) against its **actual check pass rate** in the Bench, and show it as a rate dial ("runs 12% over-confident"). The escalation threshold is set from that measured calibration, not guessed.
   - *Grounding:* the conformal and calibrated cascades (2607.25018, 2605.16604); intrinsic confidence is unreliable without calibration (2310.01798).
3. **Chronometer Certificate.** Like a COSC certificate: a model, quant and profile combination earns a per-workspace certificate by passing the user's golden set above a threshold. The catalog and model picker show the badge and its date. When the Radar sees a new Ollama or llama.cpp release, certificates show "re-certify" until the set is re-run.
   - *Grounding:* local regression tracking (5.1); public leaderboards go stale (Aider Polyglot last updated 2025-11).
4. **Movement Profiles and the Horologist.** Per-family sampling and template profiles (3.2) are versioned like calibrations (`qwen3.8/thinking@v3`). The Horologist optimiser proposes profile adjustments from the error taxonomy, and each needs the Bench's paired evidence before the user accepts it.
   - *Grounding:* lab model cards, and GEPA / error-taxonomy optimisation (2507.19457, 2602.00997).
5. **Assay Marks for MCP servers.** Like hallmarks on precious metal: every MCP server carries a fingerprint "mark" (command, executable hash, tool-list hash). A changed mark quarantines the server's tools and shows a diff in the hall's card catalogue.
   - *Grounding:* the MCP 2026-07-28 security best practices; OWASP ASI04 / LLM04.
6. **Complications on the receipt (trace dial).** Receipt complications show the OTel-shaped timing breakdown: queue wait, model swap, prefill (with prefix-cache hit), decode tok/s, and tool time. The same data exports as GenAI-semconv spans.
   - *Grounding:* OTel GenAI v0.1.0 (5.2), prefix caching (2.6).
7. **Parallel benches on the split-flap board (optional).** When the Shield computes spare KV slots, independent read-only steps run on parallel benches. The split-flap board shows "2 benches running · 1 waiting on gear swap".
   - *Grounding:* llama.cpp `-np` / `--kv-unified`, MinionS parallel subtasks (2.5).

---

## 7. Rejected ideas and why

| Idea | Why rejected (for now) |
|---|---|
| In-app LoRA / QLoRA training | Standard tooling needs Python. `llama-finetune` is "very much WIP", FP32-only and about 1B on 24 GB ([training README](https://github.com/ggml-org/llama.cpp/blob/master/examples/training/README.md)). Export JSONL and load adapters instead (4.3) |
| vLLM as a first-class Windows engine | "vLLM does not support Windows natively"; it needs Python 3.11–3.14 or WSL ([install](https://docs.vllm.ai/en/latest/getting_started/installation/gpu/)). Keep it as a generic OpenAI-compatible endpoint |
| 2–4-bit KV cache by default | Ollama calls `q4_0` a "small-medium loss in precision" ([FAQ](https://docs.ollama.com/faq)). KIVI's 2-bit result depends on a scheme GGUF cache types don't implement ([2402.02750](https://arxiv.org/abs/2402.02750)). Keep `q8_0` |
| Token-level cascades or two co-resident models | 24 GB can't hold the 27B at 32K plus another useful model (design-research G2). Escalation stays step-level and batched |
| Draft-model speculative decoding on by default | It costs VRAM the 27B can't spare. A slow draft can be slower ([LM Studio](https://lmstudio.ai/docs/app/advanced/speculative-decoding)). Ollama CUDA support is unverified. Offer n-gram speculation instead (2.7) |
| LLMLingua-2 prompt compression | Needs a separate XLM-RoBERTa encoder runtime ([2403.12968](https://arxiv.org/abs/2403.12968)), and there is no maintained Node port. Extractive trimming covers the need |
| Many-shot in-context learning | Linear context cost, tested on frontier long-context models ([2404.11018](https://arxiv.org/abs/2404.11018)). Conflicts with RULER-safe windows |
| Multi-agent debate or role-play crews | MAST finds multi-agent systems often gain little and add inter-agent misalignment failures ([2503.13657](https://arxiv.org/abs/2503.13657)). A planner-worker split with extrinsic checks is the better-evidenced shape |
| Self-review as a verifier | Self-correction without external feedback is unreliable ([2310.01798](https://arxiv.org/abs/2310.01798)). Keep deterministic checks. Generative verifiers ([2408.15240](https://arxiv.org/abs/2408.15240)) need a trained verifier model |
| Self-editing, agent-written long-term memory (MemGPT / A-MEM style) | ASI06 memory poisoning risk, and it is hard to audit. Keep user-curated memory (5.5) |
| Ollama-native reranking | No official endpoint ([issue #4510](https://github.com/ollama/ollama/issues/4510)). Use llama.cpp `/v1/rerank` |
| Late chunking | Needs token-level embeddings from a long-context embedder ([2409.04701](https://arxiv.org/abs/2409.04701)), which neither Ollama nor llama.cpp exposes on a documented endpoint (unverified). Contextual chunk headers cover most of the benefit |
| Auto-approving mutating tools based on MCP annotations | The spec says annotations are untrusted unless the server is trusted ([tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)) |
| Long unattended autonomous runs | Unchanged from v1 (design-research G7). Nothing found in 2026 sources overturns the long-horizon collapse of open models |

---

## 7a. Corrections found while implementing (2026-12-11)

Building the recommendations checked several claims above against the code and the primary sources again.

- **llama.cpp and the plan schema (2.3).** The `AcceptanceCheck` union is emitted as a plain `oneOf` of objects, which the GBNF converter compiles to an alternation. The documented limitation is `properties` *next to* `anyOf`/`oneOf`, which this schema does not have. The real problem is long bounded repetitions (`maxLength: 4000` on `reasoning`, 2000 on the report fields), which compile into very slow grammars. `schema-compat.ts` drops those bounds for llama.cpp and leaves validation to Zod. See [ADR-0008](../adr/0008-movement-profiles-at-the-provider-seam.md).
- **llama.cpp default port.** The server README now gives `--port` a default of 9931; the app still expects 8080, so the launch presets always pass `--port` explicitly.
- **Rerank response shape.** `/v1/rerank` returns the Jina shape `{results: [{index, relevance_score}]}`; only TEI-style servers return a bare `[{index, score}]`. Both are accepted.
- **MCP 2026-07-28 (5.3).** `server/discover` is optional for clients and only recommended on stdio; on Streamable HTTP the client sends a modern request and inspects a 400 body. Modern HTTP also requires `Mcp-Method`/`Mcp-Name` headers, drops sessions and cancels by closing the response stream. Error codes: `UnsupportedProtocolVersion = -32022`, `HeaderMismatch = -32020`. `resultType` may be missing (treated as complete) or `input_required` (refused for now). Not yet implemented: mirroring `x-mcp-header` parameters into `Mcp-Param-*` headers, and dropping tools with invalid annotations.
- **OpenTelemetry (5.2).** `ollama` is a well-known `gen_ai.provider.name`; llama.cpp, LM Studio and vLLM are not, so custom values are used. Cached prompt tokens map to `gen_ai.usage.cache_read.input_tokens`. Only span content is implemented, not events, and the `gen_ai.client.inference.usage.*` metrics are not emitted yet.
- **Gear Train hint mode (2.1)** and **draft-model speculation (2.7)** were not built: both cost an extra swap or VRAM and should first prove themselves on the Regression Bench.
- **Golden cases per workspace (6.3).** Certificates are per model over one golden set, not per workspace.

## 8. Sources

**Engines**
- Ollama releases (v0.40.14–v0.40.22): https://github.com/ollama/ollama/releases
- Ollama API chat / generate / embed: https://docs.ollama.com/api/chat · https://docs.ollama.com/api/generate · https://docs.ollama.com/api/embed
- Ollama structured outputs / thinking / tool calling: https://docs.ollama.com/capabilities/structured-outputs · https://docs.ollama.com/capabilities/thinking · https://docs.ollama.com/capabilities/tool-calling
- Ollama FAQ and Modelfile: https://docs.ollama.com/faq · https://docs.ollama.com/modelfile
- Ollama rerank request: https://github.com/ollama/ollama/issues/4510
- llama.cpp server README: https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- llama.cpp grammars: https://github.com/ggml-org/llama.cpp/blob/master/grammars/README.md
- llama.cpp quantize / imatrix / training: https://github.com/ggml-org/llama.cpp/blob/master/tools/quantize/README.md · https://github.com/ggml-org/llama.cpp/blob/master/tools/imatrix/README.md · https://github.com/ggml-org/llama.cpp/blob/master/examples/training/README.md
- llama.cpp FA quant fallback: https://github.com/ggml-org/llama.cpp/issues/24485
- vLLM install / structured outputs / prefix caching / speculative decoding: https://docs.vllm.ai/en/latest/getting_started/installation/gpu/ · https://docs.vllm.ai/en/latest/features/structured_outputs/ · https://docs.vllm.ai/en/latest/features/automatic_prefix_caching/ · https://docs.vllm.ai/en/latest/features/speculative_decoding/
- LM Studio speculative decoding / structured output / MCP / REST / presets / per-model: https://lmstudio.ai/docs/app/advanced/speculative-decoding · https://lmstudio.ai/docs/developer/openai-compat/structured-output · https://lmstudio.ai/docs/app/mcp · https://lmstudio.ai/docs/developer/rest · https://lmstudio.ai/docs/app/presets · https://lmstudio.ai/docs/app/advanced/per-model

**Standards**
- OpenTelemetry GenAI semconv repo and releases: https://github.com/open-telemetry/semantic-conventions-genai · https://github.com/open-telemetry/semantic-conventions-genai/releases
- MCP versioning, 2026-07-28 changelog, tools, security best practices: https://modelcontextprotocol.io/specification/versioning · https://modelcontextprotocol.io/specification/2026-07-28/changelog · https://modelcontextprotocol.io/specification/2026-07-28/server/tools · https://modelcontextprotocol.io/specification/2026-07-28/basic/security_best_practices
- MCP 2025-11-25 changelog: https://modelcontextprotocol.io/specification/2025-11-25/changelog
- OWASP LLM Top 10 2026: https://genai.owasp.org/top-10-for-llm-applications-2026/
- OWASP Top 10 for Agentic Applications: https://genai.owasp.org/2025/12/09/owasp-top-10-for-agentic-applications-the-benchmark-for-agentic-security-in-the-age-of-autonomous-ai/
- BFCL: https://proceedings.mlr.press/v267/patil25a.html · https://gorilla.cs.berkeley.edu/leaderboard.html

**Model cards**
- Qwen3-8B: https://huggingface.co/Qwen/Qwen3-8B
- Qwen3.5-27B: https://huggingface.co/Qwen/Qwen3.5-27B
- Qwen3.8-27B: https://huggingface.co/Qwen/Qwen3.8-27B
- Gemma formatting: https://gemma.ai/get-started/prompt-formatting/
- Gemma 4-31B-it: https://huggingface.co/google/gemma-4-31B-it
- Mistral Small 3.2: https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506
- gpt-oss: https://huggingface.co/openai/gpt-oss-20b · https://github.com/openai/gpt-oss
- DeepSeek-R1-Distill-Qwen-32B: https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B
- Phi-4-reasoning: https://huggingface.co/microsoft/Phi-4-reasoning

**Apps and tools**
- Aider repomap / modes / leaderboard: https://aider.chat/docs/repomap.html · https://aider.chat/docs/usage/modes.html · https://aider.chat/docs/leaderboards/
- Cline plan/act: https://docs.cline.bot/features/plan-and-act
- AnythingLLM tool selection: https://docs.anythingllm.com/agent/intelligent-tool-selection
- Open WebUI evaluation / memory: https://docs.openwebui.com/features/analytics/evaluation · https://docs.openwebui.com/features/memory/
- Msty: https://docs.msty.ai/
- OpenHands local LLMs: https://docs.openhands.dev/openhands/usage/llms/local-llms
- promptfoo: https://www.promptfoo.dev/docs/configuration/expected-outputs/
- Inspect AI: https://inspect.aisi.org.uk/
- LiveBench: https://github.com/LiveBench/LiveBench
- .txt "Say What You Mean" (blog, not peer-reviewed): https://blog.dottxt.ai/say-what-you-mean.html

**Papers (arXiv)**

Routing, cascades and orchestration:
- 2305.05176 FrugalGPT
- 2406.18665 RouteLLM
- 2310.12963 AutoMix
- 2605.16604 R2V Agent
- 2601.22132 LLM Shepherding
- 2607.25018 Conformal Cascade
- 2511.21689 ToolOrchestra
- 2502.15964 Minions
- 2610.00954 Tokenomics of SLM ensembles

Agents and verification:
- 2503.13657 MAST
- 2405.15793 SWE-agent
- 2407.01489 Agentless
- 2305.18323 ReWOO
- 2401.07324 Small LLMs are weak tool learners
- 2310.01798 Self-correction
- 2408.15240 Generative Verifiers

Test-time compute and decoding:
- 2408.03314 Test-time compute scaling
- 2501.19393 s1
- 2407.21787 Large Language Monkeys
- 2203.11171 Self-Consistency
- 2311.17311 Universal Self-Consistency
- 2211.17192 Speculative decoding
- 2503.01840 EAGLE-3

Structured output:
- 2408.02442 Let Me Speak Freely
- 2501.10868 JSONSchemaBench
- 2411.15100 XGrammar
- 2502.09061 CRANE
- 2601.07525 Thinking Before Constraining

Prompting, context length and sampling:
- 2406.06608 The Prompt Report
- 2310.11324 FormatSpread
- 2411.10541 Prompt formatting
- 2307.03172 Lost in the Middle
- 2404.06654 RULER
- 2402.14848 Same Task, More Tokens
- 2403.12968 LLMLingua-2
- 2404.11018 Many-shot ICL
- 2407.01082 min-p
- 2502.18600 Chain of Draft
- 2410.21333 Mind Your Step
- 2412.21187 Overthinking

Prompt optimisation:
- 2310.03714 DSPy
- 2406.11695 MIPROv2
- 2507.19457 GEPA
- 2406.07496 TextGrad
- 2602.00997 Error-taxonomy prompt optimisation

Quantization:
- 2402.02750 KIVI
- 2409.11055 Quantization trade-offs
- 2601.14277 llama.cpp quantization evaluation

Retrieval:
- 2506.05176 Qwen3 Embedding
- 2509.20354 EmbeddingGemma
- 2409.04701 Late Chunking
- 2401.15884 CRAG
- 2401.18059 RAPTOR

Memory:
- 2310.08560 MemGPT
- 2502.12110 A-MEM
- 2504.19413 Mem0

Fine-tuning:
- 2106.09685 LoRA
- 2305.14314 QLoRA

All papers resolve at `https://arxiv.org/abs/<id>`.

**Unverified items, collected:**
- Ollama version that added logprobs.
- Ollama GGUF/CUDA prefix-cache reuse and draft decoding.
- Whether Ollama request `options` override Modelfile defaults.
- llama-server's default sampler beyond its built-ins.
- Gemma 3 and Llama 3.3 sampling values (gated cards).
- Whether llama.cpp's current schema converter handles the `AcceptanceCheck` union. Its README says no; test it before relying on it.
- vLLM prefix-caching default.
- Exact numbers inside JSONSchemaBench and 2601.14277.
