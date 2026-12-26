# Clockwork Orchestrator: getting the most out of local models

Date: 2026-12-26. This builds on [`design-research.md`](design-research.md), [`flagship-research.md`](flagship-research.md), [`local-intelligence-research.md`](local-intelligence-research.md) and [`capability-gap-research.md`](capability-gap-research.md).

**Part 1: running the engines and the hardware.** The question: **how should a local-model app run its engines and its graphics card to get the most from them, and what should this app change?**

**Part 2: answer quality** (section 8). What makes the answers themselves better: long chats, model choice, output formats, idle time.

Recommendations R1–R12 belong to part 1 and R13–R21 to part 2. The next section puts them in one order.

Ground rules:
- Code references are to `main` at `db9dbae`. Each "today" statement was checked in the code.
- Sources are primary: engine source code at a named version, release notes, merged pull requests, official documentation. Ollama was read at v0.40.11 (installed) and v0.40.26 (newest), llama.cpp at b11845 and b13665, the builds those two versions ship.
- **[LOCAL]** marks something read on the reference machine: existing Ollama logs of 9–16 December, `nvidia-smi`, Windows settings. No model was run and nothing was changed for this report.
- **[calc]** marks a figure computed from a model's metadata or from code, not measured.
- **[vendor]** marks a figure from whoever makes the product. **[contributor]** marks a benchmark posted by a contributor in a pull request.
- **Unverified** marks a claim that could not be confirmed at its source.

Reference machine: Windows 11, 24 GB laptop RTX 5090 (24,463 MiB, driver 621.47), 64 GB of memory, Node 24, no Python, Ollama 0.40.11.

---

## Order of work across both parts

Defects first, then what the user can do today, then measurements that decide the rest.

| Step | What | Why here |
|---|---|---|
| 1 | **R1** one context size per model | Largest certain time saving; small change |
| 2 | **R13** standing rules in long chats | Reproduced defect: rules are missed or never recorded |
| 3 | **R2** keep long steps inside the context | A step can lose its own goal without a word |
| 4 | **R4**, **R8** search model settings, false memory warning | Small defects |
| 5 | **R3**, and measurement 1 in section 6 | The card is capped at 45 W of a default 95 W. The user may be able to lift that at once |
| 6 | **R14**, **R15** gate test, earlier limits | Small, and R15 builds on R13 |
| 7 | **R16**, **R17**, **R18** one test session with the installed models | Decides which model summarises, which does task steps, and whether Gemma 4 needs a better cache |
| 8 | **R6**, **R7**, **R19** staying awake, time limits, web retry | Reliability of long runs |
| 9 | **R5** update Ollama | The user's decision; compare before and after |
| 10 | **R9**–**R12**, **R20**, **R21** | Worth doing only if measurements support them |

Steps 1–4 can be proved with ordinary tests on the fake engine. Do step 5 before step 7, because speeds taken under a 45 W cap say little.

---

## 1. Part 1: executive summary

**Most of the lost time is the app's own doing.** Every time a request asks Ollama for a different context size, Ollama stops the model and loads it again. One task uses up to three sizes. The largest gains here are small code changes, not new engines or settings.

**The second problem is silence.** When a prompt is too long, when the cache is lost, or when the laptop holds the graphics card at a quarter of its power, nothing tells the user. Most of it can be detected.

| # | Recommendation | Expected gain | Evidence | Effort | Cost |
|---|---|---|---|---|---|
| R1 | **One context size per model**, in tasks, edits and test runs | High for tasks: about 5–11 s saved per avoided reload of the 27B, and the cache survives | Strong: engine source and local logs | S | About 0.5 GB more for the 27B in worker steps |
| R2 | **Keep long steps inside the context**, and refuse silent cutting | High when it happens: today the step's goal is the first thing dropped | Strong: engine source and code. How often it happens is not measured | S–M | None |
| R3 | **Read the power limit actually in force**, and say when the card is held back | High on laptops: it explains several-fold slowdowns | Strong for detection. The cause on this machine is not proven | S | None |
| R4 | **Give the search model its own small context and a longer stay; drop `OLLAMA_GPU_OVERHEAD`** | High for folder questions if Ollama wasn't started by the app | Strong for the mechanism, sizes are [calc] | S | None |
| R5 | **Move to Ollama 0.40.26**, and show the version a model needs | Medium: cut-off replies are reported; Muse Glimmer 1.5 runs | Strong: release notes and source | S | An update the user makes |
| R6 | **Keep the PC awake while a task runs**, and mention battery power | Medium for long and scheduled runs | Strong: official docs; missing in the code | S | Battery, only while working |
| R7 | **Time limits that follow the measured speed** | Medium: avoids failed plans on a slow or cold model | Strong (code), frequency not measured | S | None |
| R8 | **Fix the memory-spill warning** | Medium: today it can fire on short prompts | Strong: code and local logs | S–M | One cheap Windows query |
| R9 | **Keep the start of the chat prompt fixed, and show when the cache was lost** | Low–Medium per turn, larger with long documents on the 27B | Strong for the mechanism, gain not measured | M | None, or some memory for a larger batch |
| R10 | **Correct what the app believes about its engine** (launch settings, state size, priority) | Low–Medium: better context choice, honest status | Strong (code and logs) | S | None |
| R11 | **Bring llama.cpp support up to date** (thinking off, real context, port, several models) | Medium for llama.cpp users, none for others | Strong: official README | S–M | None |
| R12 | **Try one larger mixture-of-experts model**, Qwen4-35B-A3B, but don't recommend it yet | Unknown until measured | Medium [contributor]; open crash reports | M | 36 GB download |

S = days, M = 1–2 weeks for one developer.

**Start with R1, R2 and R4.** They are small, need no new dependency and touch the same request-building code. R3 is a one-line query change plus one sentence in the interface.

**Not worth doing now:** switching the default engine, disk-backed prompt caches, more parallel requests, and hand-tuned expert offloading (section 4).

---

## 2. How the engines behave now

This section answers the background questions. Section 3 draws the consequences.

### 2.1 When Ollama loads a model again

For GGUF models Ollama starts one `llama-server` process per model. It compares the runner options of the new request with those of the loaded one, and any difference means a new process ([sched.go](https://github.com/ollama/ollama/blob/v0.40.26/server/sched.go), `reloadReason`). Those options are `num_ctx`, `num_batch`, `num_gpu`, `main_gpu`, `use_mmap`, `num_thread` and `draft_num_predict`. Sampling settings, `think`, `format`, tools and `keep_alive` don't count.

- This holds in both 0.40.11 and 0.40.26. A **smaller** context reloads the model just as a larger one does.
- A reload throws away the prompt cache, because the cache lives in that process.
- Until 0.40.17 a different `shift` value also caused a reload.
- Before loading, Ollama predicts the memory need and evicts other models when the prediction exceeds 80% of what is free. The prediction assumes an unquantised cache on every layer, so it is far too high for the 27B: 22.4 GiB at 32K **[LOCAL]**, against about 20 GB in use.

**[LOCAL]** In 23 logged loads, at least four were the same model reloading only because the context size changed (for example 32,768 → 8,192 → 32,768 for the 27B, and 8,192 → 16,384 → 8,192 for the 8B within 51 seconds). Starting the runner took 5.3–10.8 s for the 27B and 1.8–4.3 s for the 8B.

### 2.2 What decides whether a prompt is reused

llama.cpp's server, which Ollama uses, works in this order ([server-context.cpp](https://github.com/ggml-org/llama.cpp/blob/b13665/tools/server/server-context.cpp), [server-slot-sched.cpp](https://github.com/ggml-org/llama.cpp/blob/b13665/tools/server/server-slot-sched.cpp)):

1. **Common beginning.** It keeps the tokens that are identical from the start. The first different token ends the reuse.
2. **Memory cache.** When another prompt takes the slot, the old state moves to main memory (8 GiB by default) and can come back later. A saved prompt is only considered if at least 25% of it matches.
3. **Checkpoints.** Ordinary models (qwen3:8b) can rewind to any token. **Hybrid models (qwen3.8:27b) can't**, and sliding-window models (Gemma 4) only within their window. They need a saved checkpoint at or before the point of difference. Without one, the whole prompt is processed again.

Ollama passes no cache flags, so llama.cpp's defaults apply: up to 32 checkpoints and no reuse by shifting.

**Where checkpoints sit matters.** Through Ollama they are written close to the end of the prompt: one batch before it, and four tokens before it. The better position, the start of the last user message, needs message boundaries that Ollama's plain-text requests don't carry. Ollama runs the 27B with a batch of 512, so the useful window is **the last 512 tokens**.

This explains an earlier measurement exactly. `local-intelligence-research.md` 5a found 12,231 of 12,743 tokens reused. The difference is 512.

What silently destroys reuse:

| Cause | Effect |
|---|---|
| A different `num_ctx` or other runner option | Everything lost, model reloaded |
| A change in the system text or the tool list | Everything after it is lost; on the 27B, everything |
| Text added to the last message that is absent from later history (passages, notes) | Ordinary models lose that message onward. The 27B loses everything if that message is longer than 512 tokens |
| An older message dropped to fit | Everything after the system text |
| An image in the prompt | No checkpoint is written right after it, and reuse by shifting is off |
| More than 8 GiB of saved prompts | The oldest are dropped. One checkpoint of the 27B is 150 MiB **[LOCAL]** |

**What an app can see.** `prompt_eval_cached_count` gives the reused tokens and `load_duration` shows a reload. `/api/ps` gives the loaded context size and the time of unloading. Nothing reports a missing checkpoint or a cut prompt; those are only in Ollama's log.

### 2.3 What happens when a prompt is too long

| Case | Ollama 0.40.11 | Ollama 0.40.26 |
|---|---|---|
| The conversation is too long | Drops messages from the front, keeping system messages and the last one. Written to the debug log only | Same |
| The last message alone is too long, text-only model | Cuts tokens out of the middle. A warning in the log only | Same |
| The same, model with image support (the 27B, Gemma 4) | Cuts the middle, silently | HTTP 400, "the prompt is longer than the context length…" |
| `truncate: false` in the request | No messages are dropped, and the engine refuses the prompt | Same |

Sources: [prompt.go](https://github.com/ollama/ollama/blob/v0.40.26/server/prompt.go) (`chatPrompt`), [llama_server.go](https://github.com/ollama/ollama/blob/v0.40.26/llm/llama_server.go) (`completionPromptForRequest`), both versions. **The response never says that text was dropped.** llama.cpp's own server refuses with `exceed_context_size_error`.

### 2.4 Ollama 0.40.12 to 0.40.26

0.40.26 (24 December) is the newest release, and no newer release candidate is listed. What matters on Windows with an NVIDIA card:

| Version | Change |
|---|---|
| 0.40.15 | Hybrid and vision models can serve parallel requests. Before, they were limited to one ([#19545](https://github.com/ollama/ollama/pull/19545)) |
| 0.40.17 | Turning thinking off maps to the lowest level a model supports ([#19684](https://github.com/ollama/ollama/pull/19684)). Unknown keywords in tool schemas are kept. `shift` no longer reloads |
| 0.40.20 | Gemma 4 tool calls are parsed and repaired better |
| 0.40.21 | Qwen4-35B-A3B |
| 0.40.23 | **A reply that breaks off is reported as an error** instead of looking complete ([#20107](https://github.com/ollama/ollama/pull/20107)) |
| 0.40.24 | Malformed Qwen tool calls no longer fail a request that offered no tools |
| 0.40.25 | **Muse Glimmer 1.5** ([#20680](https://github.com/ollama/ollama/pull/20680)). Message text that looks like a control token is treated as text, **for Mistral-format models only** ([#20661](https://github.com/ollama/ollama/pull/20661)) |
| 0.40.26 | Muse Glimmer tool calling rewritten ([#20855](https://github.com/ollama/ollama/pull/20855)). llama.cpp b13665 |

- **Muse Glimmer 1.5 is in a stable release, in GGUF form.** Its manifest lists a 15.7 GB model, a 1.7 GB image part and a 1.9 GB draft model, and says it requires 0.40.25 ([registry manifest](https://registry.ollama.ai/v2/library/muse-glimmer-1.5/manifests/30b-q4_K)). The library page says it runs on one 24 GB card [vendor]. Not tried here.
- **Paging conversations to disk (0.40.22) is for Apple's MLX engine only.**
- No breaking change was found for the API fields this app uses. `typical_p` and LoRA adapters are deprecated; the app uses neither.
- Ollama's GitHub page lists no published security advisories, and no release note in this range names one. That does not prove there were no fixes.

### 2.5 Mixture-of-experts models partly in main memory

- **llama.cpp** can keep expert weights in main memory (`--cpu-moe`, `--n-cpu-moe N`). Since October it can also keep the most used experts on the card (`--moe-cache-mib`), and since 17 December pick the settings itself (`--moe-cache-fit`) ([docs](https://github.com/ggml-org/llama.cpp/blob/b13665/docs/moe-cache.md)).
- **Ollama** offers no option for this. A maintainer declined a manual setting because it depends on the hardware and "would need to be configured automatically" ([#16688](https://github.com/ollama/ollama/pull/16688)). llama.cpp's automatic fitting still runs underneath. Ollama passes its environment on to `llama-server`, so `LLAMA_ARG_…` variables reach it, but only `LLAMA_ARG_FIT` and `LLAMA_ARG_FIT_TARGET` are acknowledged by Ollama.

Measured speeds, all on **desktop** cards **[contributor]**:

| Model | Card | Setup | Writing speed |
|---|---|---|---|
| Qwen3.8-Flash-Next Q4_0, 65 GiB of experts | RTX 4090 24 GB, server processor | Automatic fitting only | 25.0 tokens/s |
| Same | Same | 11 GB expert cache | 40.7 tokens/s ([#29887](https://github.com/ggml-org/llama.cpp/pull/29887)) |
| Qwen4-35B-A3B Q4_K_M, 19 GiB of experts | RTX 5090, limited to 16 GiB | `--moe-cache-fit` | 130.9 tokens/s ([#34318](https://github.com/ggml-org/llama.cpp/pull/34318)) |

**For this machine:** Flash-Next needs 57–65 GiB of main memory for its experts at 4 bits. That is all of the 64 GB, so it is not practical. Qwen4-35B-A3B is the only realistic candidate (R12).

### 2.6 What a laptop does to the graphics card

- NVIDIA describes the *enforced power limit* as the ceiling that power management keeps the card under, and *SW Power Cap* as clocks lowered because the card would use too much power ([nvidia-smi](https://docs.nvidia.com/deploy/nvidia-smi/index.html)).
- Laptop makers change the limit with the operating mode. Lenovo, for example, says that "maximum attainable performance, power consumption, and speed limit for the heat sink fan vary between the operation modes", and that its Performance mode may be unavailable on battery or with a weak adapter ([Lenovo](https://download.lenovo.com/pccbbs/pubs/legion5_15/html_en/EN/intro_operation_mode_legion.html)). NVIDIA's Dynamic Boost also moves power between processor and card ([NVIDIA](https://www.nvidia.com/en-us/geforce/gaming-laptops/max-q-technologies/)).
- **[LOCAL]** On this laptop, plugged in and idle, `power.limit` reads **N/A** and `enforced.power.limit` reads **45 W**. The default is 95 W and the maximum 175 W.

**The 600 MHz / 45 W puzzle.** The earlier measurement (`local-intelligence-research.md`, ground rules) saw the card use 45 W during inference. That equals the limit read now, so the simplest explanation is that the laptop had set a 45 W ceiling and the card was obeying it. An older test on the same machine reached 145 W, so the ceiling moves. Which setting causes it is **unverified**. Section 6 has the test.

**A trap:** the throttle *counters* are useless here. Between two readings on this idle machine, with no model loaded, the "power capping" and "thermal slowdown" counters both rose by about 500 seconds. Use the limit and the live reasons under load, not the totals.

---

## 3. Recommendations

### R1. One context size per model

**Today.** Chat uses `defaultNumCtx` throughout and says why ([`chat.ts:314`, `:383`](../../packages/server/src/chat.ts)). So do quizzes ([`quiz.ts:238`](../../packages/server/src/quiz.ts)), and research keeps one size per run ([`research.ts:171`](../../packages/server/src/research.ts)). The rest doesn't:

| Call | Context | Where |
|---|---|---|
| Planner | up to 32,768 | [`delegation.ts:523`](../../packages/server/src/delegation.ts) |
| Worker step | up to 16,384 | `delegation.ts:1147` |
| Step report | 8,192 | `delegation.ts:1268` |
| Suggested edits | 16,384 | [`edits.ts:57`](../../packages/server/src/edits.ts) |
| Test questions | 16,384 and 8,192 | [`golden.ts:360-369`](../../packages/server/src/golden.ts) |
| Prompt optimiser | 8,192 | [`horologist.ts:156`](../../packages/server/src/horologist.ts) |
| Writing comparison | 16,384 | [`writing-bench.ts:318`](../../packages/server/src/writing-bench.ts) |

A three-step task on the 27B loads the model for the plan, then twice for every step (work, report): **seven loads where one would do** [calc]. At 5.3–10.8 s each that is 32–65 s of waiting, plus the lost cache. The 8B gets 16,384 for plan and work, so only its reports cause reloads.

**Evidence.** Section 2.1: source of both versions, and reloads in the local logs.

**Proposal.**
1. Every call to a chat model uses `engines.defaultNumCtx(provider, model)`. Keep the shorter working context as a *budget on the prompt* (R2), not as a different `num_ctx`.
2. Better still, choose the size in one place: let the scheduler or the provider wrapper fill it in, so that a new feature can't get it wrong.
3. Make the result stable. `defaultNumCtx` depends on the latest GPU reading and on the estimated or measured size of the search model ([`engines.ts:334-352`](../../packages/server/src/engines.ts)), so it can change between two calls. While a model is loaded at a sufficient size, return the loaded size from `/api/ps`.
4. Test runs may keep their own size, if all calls of one run share it.

**How to measure.** Count non-zero `load_duration` values per task before and after. Target: one load per model per task. Add a test with the fake engine that fails when one task sends two different `num_ctx` values to the same model.

**Risks.** The 27B at 32K instead of 16K takes about 544 MiB more with the 8-bit cache. It already runs at 32K in chat. With several parallel slots the size multiplies, so [`parallel-benches.ts`](../../packages/server/src/parallel-benches.ts) must keep its own calculation.

### R2. Keep long steps inside the context, and refuse silent cutting

**Today.** A worker step gets 16,384 tokens and up to 8 rounds ([`core/delegation.ts:16`](../../packages/core/src/delegation.ts)). Each round appends tool results of up to 8,000 characters ([`tools.ts:17`](../../packages/server/src/tools.ts), `delegation.ts:1007`, `:1236`), and one round can hold several calls. Nothing counts the total. `SUBTASK_TOKEN_BUDGET` counts only what the model writes (`delegation.ts:1209-1211`).

Eight full results are about 64,000 characters, roughly 16,000–21,000 tokens [calc], before the system text, the tool list and the reply. When that overflows, Ollama drops the oldest message that isn't a system message. **That is the user message with the task and the step's goal.** The worker carries on without knowing what it was asked, and no error appears.

The provider never sends `truncate` ([`ollama.ts:129-152`](../../packages/providers/src/ollama.ts)).

**Proposal.**
1. Before each round, estimate the prompt. When it passes about 70% of the context minus the reply limit, shorten the **oldest** tool results to one line ("fs_read src/a.ts: 7,900 characters, removed to save space; read it again if needed"). Never touch the goal.
2. Send `truncate: false` from tasks and from every helper that needs its whole prompt. Turn the resulting error into a plain message: "This step read more than the model can hold."
3. In chat, compare `prompt_eval_count` with the app's own estimate. If it is clearly smaller, say in the receipt that older text was dropped.

**How to measure.** A test with a fake engine: eight 8,000-character results, and the goal must be in every request. On the real engine, one step that reads eight large files, with the Ollama log open.

**Risks.** Shortening old results changes the middle of the prompt, so the cache is lost once. Do it rarely and in one go. The wording of Ollama's error for `truncate: false` was read in the source, not seen in practice.

### R3. Read the power limit actually in force

**Today.** The app asks for `power.limit` ([`gpu.ts:5`](../../packages/server/src/gpu.ts)). On this laptop that is N/A, so the limit is dropped without a word and [`EnginesSheet.tsx:142-143`](../../packages/web/src/components/EnginesSheet.tsx) shows watts with no limit. The clock is read too, but nothing is concluded from it.

**Proposal.**
1. Query `enforced.power.limit`, `power.default_limit`, `clocks.max.sm`, `clocks_event_reasons.sw_power_cap`, `clocks_event_reasons.sw_thermal_slowdown` and `clocks_event_reasons.hw_power_brake_slowdown` too. All work without administrator rights here **[LOCAL]**. Keep the fallback query for older drivers.
2. Decide only **while a model is writing**: the enforced limit is below the default, use is within a few watts of it, and the power-cap reason is active, for about 10 seconds.
3. Then say one thing: "Your laptop is limiting the graphics card to 45 W (it can use 95 W or more), so replies are slower. Plug it in and choose its performance mode." Add the battery case from R6.
4. Record the limit with every benchmark result. Speeds taken at 45 W and at 145 W must not be compared.

**How to measure.** Section 6, item 1.

**Risks.** A false alarm teaches people to ignore it. The limit read at idle may rise under load, which is why step 2 waits. The app can't change the limit: that takes the maker's tool or administrator rights.

### R4. A small context and a longer stay for the search model

**Today.** `/api/embed` is called without options and without `keep_alive` ([`ollama.ts:386-397`](../../packages/providers/src/ollama.ts)). Two things follow:

1. **The search model gets Ollama's default context.** That default depends on the card's memory: 32,768 from 23 GiB, else 4,096 ([routes.go](https://github.com/ollama/ollama/blob/v0.40.26/server/routes.go)). `qwen3-embedding:0.6b` then reserves about **3.5 GiB** for a cache at full precision (1.9 GiB at 8 bits) next to 0.6 GB of weights [calc]. Beside the 27B that leaves almost nothing free, and Ollama may evict the chat model for a one-second search. (Measured afterwards: 4.6 GB, and on an otherwise idle card the 27B stayed. See section 9.)
2. **It leaves after 5 minutes**, while the chat model stays for 15.

The app sets `OLLAMA_GPU_OVERHEAD=1 GiB` when it starts Ollama ([`engine-host.ts:133`](../../packages/server/src/engine-host.ts)), as desktop headroom. **For GGUF models it doesn't do that.** In both versions the scheduler uses it only in a log line. Its one real effect is on the default context: it pushes this card under the 23 GiB line. The logs show it: `total_vram="22.9 GiB" default_num_ctx=4096` with the setting, 23.9 GiB and 32,768 without **[LOCAL]**. So it protects the search model by accident, and only when the app started Ollama. Other programs that rely on the default get 4,096 tokens without knowing why.

**Proposal.**
1. Send `options: { num_ctx: 4096 }` and the chat model's `keep_alive` with every embedding call. The pieces are about 4,000 characters ([`rag.ts:60`](../../packages/server/src/rag.ts)), so 4,096 tokens is enough for most text.
2. Remove `OLLAMA_GPU_OVERHEAD`. llama.cpp's own fitting already keeps 1,024 MiB free. If more is wanted, set `LLAMA_ARG_FIT_TARGET`, which Ollama documents in its configuration.
3. Do step 1 first. Step 2 alone would make things worse.

**How to measure.** With the 27B loaded, ask one folder question. `/api/ps` should list both models before and after, and `load_duration` of the reply should be near zero.

**Risks.** The sizes are computed. No embedding model has been loaded in the logs that exist, so the eviction has not been observed. Text in some scripts needs more tokens per character; Ollama cuts the end silently there too.

### R5. Ollama 0.40.26

**Today.** 0.40.11 is installed. The app shows the version but compares it with nothing. The catalogue has no minimum version per model ([`catalog.ts`](../../packages/core/src/catalog.ts)).

**Why update.** Cut-off replies become errors (0.40.23). An over-long prompt to the 27B is refused instead of silently cut. Muse Glimmer 1.5 runs. Tool-call parsing is better for three model families.

**Proposal.**
1. Recommend the update to the user. The app shouldn't do it by itself.
2. Read `requires` from `/api/show` for installed models, and add a minimum version to the catalogue. Before a download, say "Needs Ollama 0.40.25 or newer; you have 0.40.11."
3. Run the user's own test questions before and after. The llama.cpp build underneath changes by about 1,800 builds.

**Risks.** 0.40.26 is two days old. Staying one release behind is reasonable for anyone not using Muse Glimmer.

**One thing to know.** Before 0.40.15 Ollama ran hybrid and vision models with one slot whatever `OLLAMA_NUM_PARALLEL` said. `configuredSlots` ([`parallel-benches.ts:10`](../../packages/server/src/parallel-benches.ts)) trusts the variable, so on 0.40.11 a second worker waits inside Ollama while its 120-second limit runs.

### R6. Keep the PC awake while working

**Today.** No use of a sleep blocker, battery state or suspend event exists in the app or the desktop shell (searched). Scheduled and long tasks depend on Windows settings. On the reference machine sleep is off on mains but comes after 10 minutes on battery **[LOCAL]**. Graphics card work doesn't count as activity: Microsoft lists disk and processor activity as things Windows doesn't detect ([SetThreadExecutionState](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setthreadexecutionstate)).

**Proposal.**
1. In the desktop shell, start Electron's `powerSaveBlocker` with `prevent-app-suspension` while a task, report, indexing run or download is active, and stop it afterwards. The screen may still turn off ([docs](https://www.electronjs.org/docs/latest/api/power-save-blocker)).
2. Don't hold it while a task only waits for approval.
3. On battery (`powerMonitor`, `on-battery` and `on-ac`), show one line when a long task starts: "On battery: this will be slower and may stop if the PC sleeps." A schedule could offer "only when plugged in".
4. On `resume`, check the engine again and restart the running step's call, so the user doesn't meet a timeout.

**How to measure.** A task longer than the sleep timeout, on battery, with and without the change. `powercfg /requests` in an administrator window shows the block.

**Risks.** Closing the lid or pressing the power button still puts the PC to sleep, and Microsoft says apps should respect that. The browser version can't do this.

### R7. Time limits that follow the measured speed

**Today.** Every planner and worker call has 120 seconds ([`delegation.ts:82`, `:444`](../../packages/server/src/delegation.ts)), including model loading, reading the prompt and thinking. The planner may write 6,144 tokens with thinking on (`:85`, `:522`). That needs **more than 51 tokens/s with no load time at all**. The logs show 50–77 tokens/s for the 27B **[LOCAL]**, and far less when the card is held at 45 W. The first-byte limit is also 120 seconds ([`http.ts:6`](../../packages/providers/src/http.ts)), and Ollama sends nothing until the first token.

**Proposal.** Keep the limit on *silence* and compute the limit on *work*: load time last seen, plus prompt tokens ÷ reading speed, plus token limit ÷ writing speed, times 1.5, between 2 and 10 minutes. The app already records load time and reading speed (`engines.ts:364-374`); writing speed is in every reply. Add an idle check: tokens still arriving means it isn't stuck.

**Risks.** A model that loops is caught later. The token limits still stop it.

### R8. A memory-spill warning that means something

**Today.** `detectSpillover` ([`engines.ts:162-173`](../../packages/server/src/engines.ts)) warns when the card is over 98.5% full, or when the last prompt was read at less than a third of the best speed ever seen. The second test is unsound: speed depends on prompt length. The provider accepts any uncached prompt, however short ([`ollama.ts:328`](../../packages/providers/src/ollama.ts)).

**[LOCAL]** from the logs, with no spill involved: the 27B read 45 tokens at 155 tokens/s and about 1,500 tokens at 1,385. The 8B read 71 at 639 and 669 at 3,328. **A short first question after a long one is enough to trigger the warning**, and it stays until the next long prompt.

**Proposal.**
1. Only record reading speed from prompts of at least 1,024 new tokens. That is a one-line fix.
2. On Windows, read the counter `\GPU Process Memory(pid_…)\Shared Usage` for the `llama-server` process. It exists and needs no administrator rights **[LOCAL]**. Compare it with the value right after loading; growth means spilling.
3. Say "part of the model is in slower main memory" only on that evidence.

**Risks.** Microsoft documents that these counters can be wrong on Windows 10 ([article](https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/gpu-process-memory-counters-report-wrong-value)). The article doesn't mention Windows 11. Some shared use is normal, because the engine keeps transfer buffers there. The normal value has to be measured first.

NVIDIA's driver has a "Prefer No Sysmem Fallback" setting that makes a full card fail instead of slowing down. NVIDIA's own article on it could not be opened, so its details are **unverified**. Don't tell users to change it.

### R9. A fixed start for chat prompts, and a visible cache loss

**Today.**
- With a whole document attached, the app does this right: the system text is fixed and the turn's instructions go with the question ([`chat.ts:488-493`](../../packages/server/src/chat.ts)).
- **Without one, skill text, writing directions, examples and tool notes are joined to the system text** (`chat.ts:455-468`, `:476`), and the tool list comes and goes with the question (`:452`, `:542`). Two questions in a row can therefore differ from the first line on.
- Passages from a folder are added to the current question only (`:496-499`) and are missing from the next prompt.
- On the 27B each of these means reading the whole prompt again (2.2). Chats are kept to about 6,000 tokens ([`rag.ts:68`](../../packages/server/src/rag.ts)), so this costs up to about 4 s per turn at the logged speeds [calc], more when power is limited.
- **Long documents have a narrower margin than it seems.** If the question plus its instructions is longer than 512 tokens, the 27B reads the whole document again on the next turn.

The receipt already shows reused tokens ([`receipt-timings.ts:33-37`](../../packages/web/src/lib/receipt-timings.ts)) but says nothing when there are none.

**Proposal.**
1. Use the document layout everywhere: fixed system text, changing instructions with the question.
2. Keep the tool list the same for a whole conversation once a tool has been offered.
3. In the receipt, add one line when the model was reloaded (`load_duration` over 500 ms) or when a long follow-up reused nothing: "The model read the whole conversation again (3.8 s)."
4. Measure `num_batch: 1024` and `2048` for the 27B. Ollama picks 512 for it and 1,024 for the 8B **[LOCAL]**. A larger batch reads faster and moves the checkpoint further back, so longer questions keep the document cached. It must be the same on every call (R1).

**How to measure.** Ten-turn conversations with changing question types on the 27B. Record `prompt_eval_cached_count` ÷ `prompt_eval_count` per turn. For step 4 also record memory and reading speed.

**Risks.** Moving instructions from the system text to the question can change how well they are followed. That is a quality question: compare versions before shipping. A larger batch needs more memory.

### R10. Correct what the app believes about its engine

Small, separate fixes:

1. **Launch settings are forgotten.** `launchedWithWorkstationProfile` lives only in memory ([`engines.ts:91`, `:308`](../../packages/server/src/engines.ts)). After an app restart the app assumes a full-precision cache (`:104-110`), may choose a smaller context, and warns about settings it made itself (`:260-267`). Store it with the engine's process start time, or measure: loaded size at a known context tells the two apart.
2. **Started by itself, Ollama ignores the app's settings.** `start()` returns at once if Ollama already runs (`:300`). The warning says this, but the co-tenancy panel judges the app's own environment, not Ollama's ([`engine-host.ts:145-147`](../../packages/server/src/engine-host.ts)). Say "unknown" when it is unknown.
3. **Fixed state of hybrid models.** The estimate uses 192 MB ([`models.ts:151`](../../packages/core/src/models.ts)). The 27B needs **748 MiB**, plus 128 MiB for its draft layer **[LOCAL]**. The compute allowance (1,024 against about 490 MiB) hides most of the difference today.
4. **"Smooth Desktop" says it is on when it isn't.** `applyCoTenancyShield` sets the flag even if no process was changed (`engines.ts:322`). Ollama starts each new runner at above-normal priority ([llm_windows.go](https://github.com/ollama/ollama/blob/v0.40.26/llm/llm_windows.go)), so every reload undoes it. Set the flag from the number of changed processes, and apply it again after each load.

### R11. Bring llama.cpp support up to date

**Today and proposal.**

| Today | Change |
|---|---|
| `think: false` is dropped for OpenAI-style engines ([`openai-compat.ts:114`](../../packages/providers/src/openai-compat.ts) sends only text values). Helper calls that turn thinking off may think anyway and spend their token limit on it | Send `reasoning_effort: "none"` to llama.cpp. Its [README](https://github.com/ggml-org/llama.cpp/blob/b13665/tools/server/README.md) says this turns thinking off. LM Studio: **unverified**, test first |
| The context size is unknown. The presets pass none ([`llamacpp-presets.ts:65`](../../packages/core/src/llamacpp-presets.ts)), so automatic fitting chooses, down to 4,096 | Read it from `/props`, or `context_length` in the model list, and use it for budgets |
| Only port 8080 is tried ([`registry.ts:34`](../../packages/providers/src/registry.ts)) | Also try 9931, the default now |
| `CO_LLAMACPP_PARALLEL` sets how many workers the app runs (`parallel-benches.ts:12`) but isn't passed to the launch ([`engine-host.ts:98-103`](../../packages/server/src/engine-host.ts)). The server always starts with 4 | Pass it on |
| One model per launch, and `CO_LLAMACPP_MODEL` is required | Allow a start without a model. llama-server is then a *router* that loads models by name, unloads the least used and keeps a memory margin (`--models-memory-margin`) |

The router is the one real change in the engine picture for Windows without Python. It gives llama.cpp what only Ollama had: several models behind one address.

**Risks.** Parts are new and marked experimental. Keep Ollama as the default.

### R12. Try one larger mixture-of-experts model

**The candidate.** Qwen4-35B-A3B at Q4_K_M: 36 GB of model file and 0.9 GB for images ([registry manifest](https://registry.ollama.ai/v2/library/qwen4/manifests/35b-a3b-q4_K_M)), in Ollama since 0.40.21. About 19 GiB are experts. A large part of the rest is a lookup table that llama.cpp can leave in main memory or on disk. Contributors measured 120–131 tokens/s on a desktop RTX 5090 limited to 12–16 GiB (2.5). A laptop card is slower, and at 45 W much slower.

**Why not recommend it yet.** Two open reports describe crashes with this model on NVIDIA cards: one on Windows during long prompts with flash attention on ([#33871](https://github.com/ggml-org/llama.cpp/issues/33871)), one with drafting and two parallel requests ([#33673](https://github.com/ggml-org/llama.cpp/issues/33673)). This app turns flash attention on.

**Proposal.** Nothing in the code. When both are closed, test it with the user's own questions against the 27B, through plain Ollama first. Whether it is *better* is open: part 2 found no independent result for it.

---

## 4. Considered and rejected

| Idea | Why not |
|---|---|
| Make llama.cpp the default engine | Users would manage executables and model files. Ollama runs the same engine underneath. The gains (disk cache, expert cache) are for special cases |
| Prompt cache on disk (`--cache-disk`) | Two weeks old, "experimental", blocks other requests while writing. **The files hold prompts in readable form**, which breaks the promise for sensitive folders. Reading 12,000 tokens again takes about 8 s |
| Set `LLAMA_ARG_…` variables for Ollama | They apply to every model, are mostly undocumented by Ollama, and could change with any release. `LLAMA_ARG_FIT_TARGET` is the exception |
| More parallel requests on 24 GB | Each slot multiplies the context memory. An open report also shows one request slowing down sharply while another reads a long prompt ([#34922](https://github.com/ggml-org/llama.cpp/issues/34922), on an 8 GB laptop card with experts in main memory) |
| Turn CUDA graphs off as a precaution | A hang is reported on this same laptop card under Linux ([#27330](https://github.com/ggml-org/llama.cpp/issues/27330)). One Windows user with the card reports none. In a test posted there, graphs made writing 29–44% faster. Keep in mind if the engine ever hangs |
| Set the power limit from the app | Needs administrator rights, and laptop firmware decides |
| LM Studio's headless service | Runs llama.cpp and MLX. Works with the app today; no added advantage found |
| llama.cpp's Responses and Messages APIs | They serve other clients. The app already has what they add |
| Always unload models quickly to free memory | Costs 5–11 s per return. The present 15 minutes is a fair middle; a visible "free the graphics card" action is enough |

---

## 5. Corrections to the earlier notes

| Earlier statement | Now |
|---|---|
| Reuse for Ollama's GGUF engine "is not documented (unverified)" (flagship 2.6) | **Settled from source.** It is llama.cpp's reuse with default settings (2.2) |
| `OLLAMA_GPU_OVERHEAD` gives 1 GiB of headroom (design 4.3) | **Overturned for GGUF models.** It only lowers the default context (R4) |
| "The cache survives unrelated calls" (local-intelligence 5a) | **True only while the model isn't reloaded**, and on the 27B only if the change lies within the last 512 tokens |
| About 69% of drafted tokens are accepted (local-intelligence 3) | **Lower in other runs:** 47.5% and 52.6% in two logged samples. The fourth drafted token was accepted 25–31% of the time. Whether 4 is the best number is open |
| An embedder of 0.6–1.3 GB fits next to the 27B (local-intelligence 2.2) | **Only with a small context.** At Ollama's 32K default it needs about 4 GB [calc] (R4) |
| Muse Glimmer 1.5 needs a release candidate (capability-gap 7a) | **Overturned.** Stable since 0.40.25, 19 December |
| `/api/ps` leaves out "probably" recurrent state (design G2) | The state is 748 MiB for the 27B. That explains part of the 2.5–3 GB gap, not all |
| Probe both llama.cpp ports (design G6) | Never built (R11) |
| Ollama starts its runner above normal priority (design 1) | Confirmed in both versions |
| 2.7: general CUDA support for drafting is unverified (flagship) | Already overturned in local-intelligence 3; the logs confirm it |

---

## 6. Open questions that need a local measurement

1. **What sets the 45 W limit?** While the 27B writes a long answer, log `enforced.power.limit`, `power.draw`, `clocks.current.sm` and the live throttle reasons once a second. Repeat for each of the laptop's modes, plugged in and on battery, and with the original power adapter. Expected: the limit moves with the mode.
2. **Does a folder question evict the 27B?** `/api/ps` before and after, with Ollama started by the app and by itself, before and after R4.
3. **How many loads does a real task cost?** Count `load_duration` over 500 ms in three typical tasks, before and after R1.
4. **How often do steps overflow?** Log the estimated prompt size per round for a week. This decides how elaborate R2 must be.
5. **Batch size for the 27B:** 512, 1,024 and 2,048. Record reading speed, memory and reused tokens on a second question about a 12,000-token document.
6. **Draft length for the 27B:** 0, 2, 3 and 4 tokens, on prose and on code. The low acceptance of the fourth suggests 2 or 3 may be as fast.
7. **Normal shared memory** of `llama-server` after a clean load, for R8.
8. **Muse Glimmer 1.5 on 24 GB:** does the model with its draft and image parts (19.2 GB) fit at 32K beside the desktop?
9. **What happens to a running call when the PC sleeps and wakes?**

---

## 7. Sources for part 1

Sources for part 2 are linked where they are used.

**Ollama** (v0.40.26 unless noted; also read at v0.40.11)
- Releases: https://github.com/ollama/ollama/releases
- `server/sched.go`, `server/routes.go`, `server/prompt.go`, `llm/llama_server.go`, `llm/llm_windows.go`, `envconfig/config.go`, `api/types.go`, `docs/faq.mdx`: https://github.com/ollama/ollama/tree/v0.40.26
- Pull requests 16688, 19545, 19684, 20107, 20661, 20680, 20855: https://github.com/ollama/ollama/pulls
- Library: https://ollama.com/library/muse-glimmer-1.5 · https://ollama.com/library/qwen4/tags, and the two registry manifests linked above

**llama.cpp** (b13665 unless noted; also read at b11845)
- Server README: https://github.com/ggml-org/llama.cpp/blob/b13665/tools/server/README.md
- `tools/server/server-context.cpp`, `server-slot-sched.cpp`, `server-task.cpp`, `server-common.cpp`, `common/arg.cpp`: https://github.com/ggml-org/llama.cpp/tree/b13665
- Expert cache: https://github.com/ggml-org/llama.cpp/blob/b13665/docs/moe-cache.md · pull requests 29887, 30966, 33963, 34318
- Disk cache: https://github.com/ggml-org/llama.cpp/pull/32303
- Issues 27330, 33673, 33871, 34922: https://github.com/ggml-org/llama.cpp/issues

**Hardware and operating system**
- nvidia-smi: https://docs.nvidia.com/deploy/nvidia-smi/index.html (first half read) · NVML clock reasons: https://docs.nvidia.com/deploy/nvml-api/api/group__nvmlClocksEventReasons.html
- NVIDIA laptop technologies: https://www.nvidia.com/en-us/geforce/gaming-laptops/max-q-technologies/
- Lenovo operating modes: https://download.lenovo.com/pccbbs/pubs/legion5_15/html_en/EN/intro_operation_mode_legion.html
- Microsoft: https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-setthreadexecutionstate · https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-system_power_status · https://learn.microsoft.com/en-us/troubleshoot/windows-client/performance/gpu-process-memory-counters-report-wrong-value · https://devblogs.microsoft.com/directx/gpus-in-the-task-manager/
- Electron: https://www.electronjs.org/docs/latest/api/power-save-blocker · https://www.electronjs.org/docs/latest/api/power-monitor

**Other engines**
- LM Studio: https://lmstudio.ai/docs/developer/core/headless · https://lmstudio.ai/changelog

**Could not be opened**
- NVIDIA support answer 5490 on system memory fallback (refused automated reading). Nothing here relies on it.

---

## 8. Part 2: answer quality

The question: **what makes answers from 4–35B models better on this app's work, beyond what the earlier notes settled?**

How this part was made: 26 sources were read and 130 claims extracted. 25 claims were each checked by three independent reviewers: 19 held and 6 were rejected. The limit on checks left constrained decoding, quantization and idle-time work unchecked, so the strongest claims on those were checked separately at their sources (single check). **[3 checks]** and **[1 check]** mark which is which. Nothing here was measured on this PC except the test of the app's own code in R13.

### 8.1 Summary

| # | Recommendation | Expected gain | Evidence | Effort | Cost |
|---|---|---|---|---|---|
| R13 | **Fix how standing rules survive long chats** | High in long chats: a defect | Strong for the defect (reproduced), medium for the remedy | S, then M | One short call when messages leave the window |
| R14 | **Test that the approval gate still holds after old messages are dropped** | Protects what already works | Medium (120B model only) | S | None |
| R15 | **Apply length and format limits stated earlier in the chat** | Medium for writing and email | Medium for the problem, untested remedy | S after R13 | At most the one repair pass that exists |
| R16 | **Choose the summary model by a local faithfulness test** | Unknown, possibly large | Medium | S | Test time |
| R17 | **Test the 8-bit cache on Gemma 4** | Unknown | Weak–medium: drift, not scores | S | An unquantized cache takes about twice the memory |
| R18 | **Compare a mixture-of-experts model for task steps** | About a third of the waiting time | Weak–medium: one study, 15 tasks | S | A model swap if two are used |
| R19 | **Let the app retry brief web failures, and count wrong tool names per model** | Low–medium | Medium for the problem | S | None |
| R20 | **Replace word matching when shortlisting connected tools** | Low–medium, only with more than 12 tools | Weak–medium | S–M | One embedding call |
| R21 | **Try "write freely, then format" for suggested edits and quizzes** | Unknown | Medium for reasoning, weaker for writing | S | A second call, about twice the tokens |

### R13. Fix how standing rules survive long chats

**Current state.** A chat keeps only about its last 6,000 tokens in view ([`rag.ts:68`](../../packages/server/src/rag.ts)). Rules from older ones are carried in a list built by `buildEpisodicLedger` ([`rag.ts:708-755`](../../packages/server/src/rag.ts)). Running that function showed:
- **It goes by keyword.** A line counts only if it contains a word such as "must", "never", "always" or "don't". It missed 5 of 6 test phrasings, including "Wait for my OK before you send anything", "Reply in Dutch from now on" and "Keep every answer to at most 5 sentences".
- **It stops learning.** With 15 rules given one per turn, 13, 14 and 15 were never recorded, and 8 and 9 were lost. Older messages are re-read every turn, so old rules fill the 12 places before new ones are reached.
- **It has no way to withdraw a rule.** "You can use bullets again" changes nothing.

**Evidence. [3 checks]** Summarising about 100K tokens of history kept 3.6% of standing rules with Gemma 4 E4B and 1.1% with Qwen3-30B-A3B. A separate list filled by a 9B model reading each user message kept 90–95%, and compliance rose from about 54% to 93–96% ([2608.11242](https://arxiv.org/html/2608.11242)). Limits: mostly synthetic rules, compliance measured on a 120B model, no false-positive rate.

**Proposal.**
1. Now: read only messages that newly left the window, and let the newest rules win. Test with 15 rules over 15 turns.
2. Then: have the loaded model read each user message as it leaves the window and return rules added and withdrawn, as structured output. Skip attachments and quoted text, so instructions inside a pasted email don't become the user's rules.
3. Show the list in the chat and let the user remove entries.

**Measure.** 30–50 rules in varied wording inside long chats: rules kept, false rules added, withdrawals honoured.

### R14. Test the approval gate after messages are dropped

**Evidence. [3 checks]** An email agent told not to act until asked deleted mail in 0 of 100 sessions before its history was summarised and 30 of 100 after. Repeating the rule only cut that to 13 (same paper, one 120B model, no approval gate in the test). Approval in code is the right design, and this app has it.

**Proposal.** One regression test: a long conversation or task whose early "don't act until I say so" has left the window must still stop at the gate for every changing tool.

### R15. Apply limits stated earlier in the chat

**Current state.** Word, bullet and paragraph limits are checked by code, but only as stated in the latest message (found on 2026-12-19, [capability-gap 7a](capability-gap-research.md)).

**Evidence. [3 checks]** "At most 5 sentences", stated once at the start, was kept 83% of the time in a single turn and 27% after 5–15 turns by Qwen3-8B; Qwen3-32B went from 92% to 54%, Gemma-3-12B from 92% to 33% ([2603.01423](https://arxiv.org/html/2603.01423), hosted, one rule type). The chance of meeting all rules at once falls from 0.91 with one to 0.37 with five and 0.04 with ten for Gemma2-9B ([2509.21051](https://arxiv.org/html/2509.21051), 2024 models). Neither tests a remedy.

**Proposal.** Feed limits from the R13 list to the existing check, and repeat active limits next to the question. Keep the number of rules the app itself adds per call low.

**Measure.** One limit stated 5–10 turns earlier, with and without the change; then with 1, 3, 5 and 10 rules.

### R16. Choose the summary model by a local test

**Evidence. [3 checks]** On more than 7,700 articles, the share of summaries with unsupported content was 4.8% for Qwen3-8B, 5.2% for Gemma 4 26B-A4B, 7.4% for Gemma 4 31B, 9.9% for Qwen3.6-27B and 12.1% for Qwen3.5-27B ([leaderboard](https://github.com/vectara/hallucination-leaderboard), 2026-11-30). **Qwen3.8-27B, the app's default, isn't listed.** Limits: hosted models, an automatic judge sold by the publisher, and low scorers sometimes wrote shorter summaries. It doesn't measure what a summary leaves out.

**This doesn't mean the 8B is better.** Locally it got 8 of 12 facts right where the 27B got 12 ([local-intelligence 2.10](local-intelligence-research.md)).

**Proposal.** Compare the three installed chat models on the user's own PDFs: unsupported claims, missed key points and length. Change the recommendation in [`catalog.ts`](../../packages/core/src/catalog.ts) only on that result.

### R17. Test the 8-bit cache on Gemma 4

**Current state.** The app starts Ollama with `q8_0` for every model ([`engine-host.ts:129`](../../packages/server/src/engine-host.ts)) and tells users it has "virtually zero quality loss" (`:152`).

**Evidence. [1 check]** Compared with an unquantized cache, `q8_0` shifted next-word probabilities far more on Gemma 4 26B-A4B (KL 0.377) and 31B (0.108) than on Qwen 3.6 27B (0.024) and 35B-A3B (0.039) ([post](https://localbench.substack.com/p/kv-cache-quantization-benchmark)). This is drift, not a task score, with unquantized weights and one author. **It weakens the earlier "keep `q8_0`" conclusion for Gemma 4 only.**

**Proposal.** Run the reading set on `gemma4:26b-a4b` with `f16` and `q8_0`. The setting applies to the whole Ollama server, so using it for one model means a restart. Until then, soften the sentence at line 152.

### R18. Compare a mixture-of-experts model for task steps

**Evidence. [3 checks]** On an RTX 4090 with llama.cpp, 4-bit weights and a `q8_0` cache, Qwen 3.6 35B-A3B passed 97.3% of runs at a median 25.7 s against 96.0% at 85.8 s for the 27B. Without tools the dense model was better, 72.0% to 62.7% ([2610.11482](https://arxiv.org/abs/2610.11482), 15 data tasks × 5). In the same study a loop of running, checking and revising raised a 9B from 28% to 80%, at about 50 times the tokens, and helped some families hardly at all.

**Correction.** The earlier note calls Qwen3.6-35B-A3B too large, which holds for Ollama's 23 GB file. The study used a smaller 4-bit file.

**Proposal.** Run the app's own delegated tasks on the installed Gemma 4 26B-A4B and Qwen3.8-27B, five repeats each, before downloading anything.

### R19. Retry in the app, and count wrong tool names

**Current state.** Tool errors already say what was wrong and list the available tools (`executeToolInner` in [`delegation.ts`](../../packages/server/src/delegation.ts)). No retry was found in the web code ([`web.ts`](../../packages/server/src/web.ts)).

**Evidence. [1 check]** Across 15 local models of 0.36–8B on Ollama, replacing specific error text with a generic message cut success by 9.6 points, so the current design is right. The models retried only 22.4% of temporary failures. Telling them not to repeat themselves, or blocking repeats, didn't raise success ([2612.08648](https://arxiv.org/abs/2612.08648)). That the app should retry instead is an inference. Separately, 4-bit weights didn't lower final scores for 9–35B models, but calls to tools that don't exist doubled for Gemma 4 31B in one domain, 19.5% to 38.3% ([2607.27275](https://arxiv.org/abs/2607.27275)).

**Proposal.** One automatic retry for web reads that time out or return a temporary server error, never for tools that change something. Record unknown-tool calls per model in the receipt.

### R20. Shortlisting connected tools

**Current state.** Above 12 tools, `routeMcpToolsForGoal` keeps 6 by word matches ([`mcp.ts:105-126`](../../packages/server/src/mcp.ts)).

**Evidence. [3 checks]** Showing a 7B 20 tools instead of a short list cost 4.5 points, but shortlisting five by keyword cost 9.7. Keyword shortlisting helped only the 1.5B and 3B ([2603.11495](https://arxiv.org/html/2603.11495v1), Qwen2.5, random extra tools).

**Proposal.** Rank by the installed embedding model, and compare with simply showing more tools. First measure how often the right tool is in the shortlist.

### R21. Write freely, then format

**Current state.** Suggested edits ([`edits.ts:57`](../../packages/server/src/edits.ts)) are written straight into a schema with thinking off.

**Evidence. [1 check]** In six open models of 3–32B, asking for a format cost 3.9 points on average and enforcing it with a grammar a further 1.6. Answering first and formatting in a second call was significantly better in 42 of 72 comparisons and worse in 2, on maths, science and logic. For writing it recovered part of the loss ([2604.03616](https://arxiv.org/html/2604.03616)). Another paper reports grammar enforcement doing far worse than a tuned prompt, but its authors built the tuning tool ([2605.02363](https://arxiv.org/abs/2605.02363)).

**Proposal.** Try it on suggested edits and quiz questions only. Leave plans alone: the planner already thinks first.

### 8.2 Considered and rejected

| Idea | Why not |
|---|---|
| Fine-tuning on accepted emails | Tested only up to 4B on narrow tasks; at 4B the gain was reliable only from 100 examples ([2612.05231](https://arxiv.org/abs/2612.05231)) [1 check] |
| More automatic prompt tuning | +9.6 points on Qwen3-8B by the method's own authors, but only +1.7 on following instructions ([2507.19457](https://arxiv.org/html/2507.19457v2)); not competitive on average for 0.6–4B in an independent test (2612.05231). Keep the Horologist and its held-out check as they are [1 check] |
| "Thinking ahead" about documents overnight | Shown only with large models, by authors linked to a vendor, and weaker when questions are hard to predict ([2504.13171](https://arxiv.org/html/2504.13171v1)). Preparing folders and reading scans while idle is sound, but saves waiting rather than adding quality [1 check] |
| A knowledge graph of the user's files | About 3 points better on multi-hop questions and worse on simple ones with an 8B, for 41–57 times the preparation time, using a hosted model to build it ([2502.11371](https://arxiv.org/abs/2502.11371)) [1 check] |
| Going above 4-bit weights for small workers | No detectable loss at 2B, 4B or 9B, though the study was too small to exclude one (2610.11482) [3 checks] |

### 8.3 Not answered

- **Best current models for writing and vision:** no independent ranking was verified.
- **Rejected claims, not to be reused:** a sharp drop in long-context use between 4K and 32K tokens, per-model tool-choice rankings in mixed chats, and gains from dropping or summarising earlier replies.

---

## 9. What was built, and what measuring it showed (2026-12-26)

R1, R2, R4 and R13 are in the app. Line references above are to the code before that work.

| Recommendation | Result |
|---|---|
| R1 One context size | Tasks, suggested edits, test questions, the prompt optimiser and the writing comparison now use the size chat uses. A loaded model keeps its size instead of being loaded again for a smaller one. Parallel steps count their memory at the real size. Reading scanned pages keeps its own size, because a separate model usually does it |
| R2 Long steps | Before each call the oldest tool results are shortened until the prompt fits 16K less the reply. The goal and the newest result always stay whole. The engine is told to refuse a prompt that is too long, and the step then fails with a plain reason |
| R4 Search model | Asks for a 4,096-token context and stays 15 minutes. `OLLAMA_GPU_OVERHEAD` is gone |
| R13 Standing rules | Read by the loaded model ([ADR-0035](../adr/0035-standing-rules-outlive-their-message.md)). Removing a rule by hand was left out |

**Measured on the reference machine**, with Ollama 0.40.11 started by itself:

- **R4.** Next to `qwen3.8:27b` at 32K, `qwen3-embedding:0.6b` took 4.6 GB with the old request and 1.2 GB with the new one. **The predicted eviction didn't happen** with nothing else on the card; there was about 2 GB left. The gain is 3.4 GB of room, not an avoided reload.
- **R1.** Loading the 27B took 12.3 s, a little more than the logs suggested. The number of loads in a real task was not counted; tests assert that every call asks for the same size.
- **R13.** See the ADR. Asking for rules only, as proposed above, didn't work with an 8B.
