# Clockwork Orchestrator: getting more intelligent results from local models

Date: 2026-12-18. This builds on [`design-research.md`](design-research.md) and [`flagship-research.md`](flagship-research.md) and reports only what is new: gaps in the current code, evidence published or checked since, and earlier conclusions that no longer hold.

The question: **what would make answers from local models noticeably better for inbox triage, PDF summaries, research, writing and IEEE academic writing?**

Ground rules:
- Code references are to `main` at `da8ebd8`. Each gap was checked in the code, not taken from the docs.
- Sources are primary: papers, model cards, official docs, source code. Where a page was read only as an abstract, the text says so.
- **[vendor]** marks a result reported by whoever made the model. **[large]** marks a result obtained with large hosted models that may not carry over to 4–30B ones. **Unverified** marks a claim that could not be confirmed at its source.
- **[LOCAL]** marks a measurement made for this report on the reference machine (24 GB RTX-class laptop GPU, Windows 11, Ollama 0.40.11, `qwen3:8b` and `qwen3.8:27b`, both Q4_K_M). These are small checks, not benchmarks. The GPU was running at about 600 MHz and 45 W, so only relative times mean anything.

---

## 1. Executive summary

The main finding is that **the largest gains are not new models or cleverer sampling. The model often never sees the text it needs.** An attached PDF disappears after one message, folder search runs on the raw wording of a follow-up, and a research report reads the first 5,000 characters of each page.

| # | Recommendation | Expected gain | Evidence | Effort | VRAM / latency cost | Helps |
|---|---|---|---|---|---|---|
| 1 | **Keep an attached document in the conversation**, and put it before the question | High: follow-up questions about a PDF currently get no PDF | Strong (code) | S | None. Follow-ups are much faster if the document is also read whole (item 10) | PDF, academic, chat |
| 2 | **Make folder search work as designed**: an embedder that stays loaded, query prefixes, a working "nothing found" gate, and follow-up rewriting | High for folder questions | Strong (code and papers) | S–M | 0.6–1.3 GB; one short call per follow-up | Research, academic, chat |
| 3 | **Give the report writer the right text**: relevant passages instead of page openings, arXiv PDFs instead of abstract pages, one fixed second search round | High for web research | Strong for the reading defects (code), medium for the second round | S, then M | None; the second round adds 1–2 calls | Research, academic |
| 4 | **Check that each claim is supported by its source**, read from one token of the loaded model | Medium–High: catches wrong statements that contain no wrong figure | Medium | M | No extra model; one short call per claim | PDF, research, academic |
| 5 | **Make the benches able to detect a real change**: run the app's pipeline, paired, with repeats and harder items | Indirect, but every other item needs it | Strong (statistics) | M | Bench time only | All |
| 6 | **A dedicated OCR model**, also for pages with tables | Medium, scans and tables only | Medium [vendor] | S–M | 1.8–2.7 GB while reading | PDF |
| 7 | **Learn from edits**: store draft and final pairs and reuse the nearest ones | Medium | Medium, mostly simulated users | M | A few hundred prompt tokens | Inbox, writing |
| 8 | **Give delegated tasks the folder index** as a tool | Medium | Medium [large] | S | None | Delegated research |
| 9 | **Refresh the model catalogue**; add embedder, reranker and OCR roles | Low–Medium | Medium [vendor] | S | Varies | All |
| 10 | **Better reading of long documents**: use the larger model, split at page boundaries, and test reading whole | Unproven for facts; possible for summaries | Small local check: no difference in fact answers. Papers are mixed | S | 32K context, already the 27B default | PDF, academic |

S = days, M = 1–2 weeks for one developer.

**Do these first: 1, 2 and 3.** They fix defects that can be proved with ordinary deterministic tests, so they don't have to wait for a better bench. Do 5 next, because 4, 7 and 10 need it to be judged fairly.

---

## 2. Recommendations

### 2.1 Keep the attached document in the conversation

**Current state.**
- An attachment is used for one turn only. The stored message keeps `[Attached: name (N chars)]`, not the text ([`chat.ts:158-160`](../../packages/server/src/chat.ts)).
- History for the next turn is rebuilt from stored messages ([`chat.ts:373-380`](../../packages/server/src/chat.ts)), and the composer clears the attachment after sending ([`Thread.tsx:575-582`](../../packages/web/src/components/Thread.tsx)).
- So a second question about the same PDF ("and what were the limitations?") reaches the model with only its own earlier answer to go on. Nothing tells the user. The writing checks against the source are skipped too, because they need `body.attachment` ([`chat.ts:655`](../../packages/server/src/chat.ts)).
- The question is placed **before** the document ([`chat.ts:393`](../../packages/server/src/chat.ts)), so each new question changes the start of the prompt and the whole document must be processed again.
- Ollama reports `prompt_eval_cached_count`, the number of prompt tokens read from the cache ([chat API](https://docs.ollama.com/api/chat)). The Ollama provider doesn't read it ([`ollama.ts:56-76`](../../packages/providers/src/ollama.ts)), although the receipt already has a field for it, so this waste is invisible.

**Evidence.**
- The loss is certain from the code; no study is needed.
- **[LOCAL]** Three questions on one 12-page paper, read whole (about 20,000 tokens, 32K context):

| Model | Order | Prompt processing, question 1 | Question 2 | Question 3 |
|---|---|---|---|---|
| 27B | question, then document (the app's order) | 43.6 s | 43.7 s | 43.6 s |
| 27B | document, then question | 44.0 s | **1.8 s** | **1.8 s** |
| 8B | question, then document (the app's order) | 16.7 s | 15.8 s | 15.4 s |
| 8B | document, then question | 15.4 s | **0.1 s** | **under 0.1 s** |

With the document first, 19,827 of about 20,330 tokens (27B) and 19,914 of about 19,930 (8B) came from the cache.

**This speed-up needs the document to be read whole.** Above 5,000 tokens the app splits it and runs one extraction call per part for every question (2.10), so a kept document would be read again, part by part, on each follow-up. Keeping the document is worth doing either way. The speed-up arrives only with step 5 of 2.10.

**Proposal.**
1. Store the extracted text once per conversation in a new table (`conversation_documents`: conversation id, name, SHA-256, text), and delete it with the conversation. Add a migration in `store.ts`.
2. In `chat.ts`, keep the document active for later turns until the user removes it. Show it as a chip on the composer with a remove button.
3. Build the prompt as system text, then document, then conversation, then question. The app's date line and per-request directives sit in the system prompt today; move anything that changes per turn after the document, or the cache is lost.
4. Parse `prompt_eval_cached_count` in `ollama.ts` into `cachedPromptTokens`.

**How to measure.** Integration tests on the fake engine: the second turn's request must contain the document, and the bytes before the question must be identical across turns. On a real engine, the receipt's cached-token count should be close to the document's length from the second question on.

**Risks.**
- Documents from sensitive work would now be stored in the app's database. Conversations already are, but say so in the UI and delete both together.
- A large document leaves less room for history. Count it in `buildActiveWindowHistory` ([`rag.ts:679-696`](../../packages/server/src/rag.ts)), which currently ignores attachments and passages when it sizes the window.

### 2.2 Make folder search work as designed

The pipeline is well built, but several defects keep it from reaching its design. They interact, so they should ship together.

**Current state.**

| Gap | Where | Effect |
|---|---|---|
| The launcher sets `OLLAMA_MAX_LOADED_MODELS=1` | [`engine-host.ts:131`](../../packages/server/src/engine-host.ts) | When the app starts Ollama, an installed embedder and the chat model can't be loaded together, so each folder question should force two model swaps (follows from the setting; not measured) |
| Without an embedder, search is keywords only | [`rag.ts:304-314`](../../packages/server/src/rag.ts) | The reference machine has no embedder, so hybrid search has never been active there |
| Any dense hit makes the result "grounded" | [`rag.ts:570`](../../packages/server/src/rag.ts), with a 0.18 similarity floor at line 505 | Installing an embedder without a reranker effectively turns off the "nothing found" warning |
| Queries are embedded with no instruction | [`rag.ts:501`](../../packages/server/src/rag.ts) | Against the model cards (below) |
| Only 2,000 stored vectors are read | [`rag.ts:370`](../../packages/server/src/rag.ts) | Chunks beyond that are silently missing from dense search. At about 3 chunks per PDF page **[LOCAL]**, that is roughly 650 pages |
| The search uses the raw last message | [`chat.ts:279`](../../packages/server/src/chat.ts) | "What about the second one?" searches for `second` and `one` **[LOCAL]** |
| Search terms are ASCII only | [`rag.ts:194-198`](../../packages/server/src/rag.ts) | German "Größe der Prüfung für Übungen" becomes `Gr`, `der`, `Pr`, `fung`, `bungen` **[LOCAL]** |
| Retrieved chunks are ordered by score | [`rag.ts:540`](../../packages/server/src/rag.ts) | Text from one document arrives out of order |

**Evidence.**
- **Dense search matters most for prose questions.** On a 2026 study of financial PDFs, keyword search had an MRR of 0.210 on narrative questions against 0.700 for a 560M dense model; on table questions the gap was smaller, 0.677 against 0.751 ([2604.12047](https://arxiv.org/abs/2604.12047), Table 6). It indexed only a few hundred pages, so the sizes of the gaps may not transfer.
- **Query prefixes.** Qwen says leaving out the query instruction costs about 1–5% in retrieval [vendor] ([card](https://huggingface.co/Qwen/Qwen3-Embedding-0.6B)). EmbeddingGemma 2 asks for `task: search result | query: …` on queries and `title: … | text: …` on documents ([card](https://huggingface.co/google/embeddinggemma-2)).
- **Follow-up rewriting has the best support of any retrieval change here:**
  - On the 260 follow-ups that depend on earlier turns in MT-RAG, Recall@5 rose from 0.26 with the raw question to 0.36 with a prompted Mixtral 8x7B and 0.44 with an 8B model fine-tuned for rewriting. Human rewrites gave 0.48. On self-contained questions there was almost no change ([2504.11704](https://arxiv.org/abs/2504.11704), Tables 3–4).
  - A fine-tuned 7B rewriter improved nDCG@5 from 0.371 to 0.422. Asking for several query variants made it *worse* (0.350), and temperature 1.0 lost most of the gain ([2605.12028](https://arxiv.org/abs/2605.12028)).
  - The winning system in the same competition did gain from five variants, but with large hosted models [large] ([2603.10524](https://arxiv.org/abs/2603.10524)).
  - So: one rewrite, at low temperature, only for follow-ups. A prompted 4–9B model is likely to gain less than a fine-tuned one.
- **Original order.** Putting retrieved passages back in document order matched or beat more complex pipelines on several long-document benchmarks ([2506.03989](https://arxiv.org/abs/2506.03989)).
- **Saying "not found".** The winners of the competition above name the decision whether a question is answerable, not retrieval coverage, as the main bottleneck ([2603.10524](https://arxiv.org/abs/2603.10524)). Smaller models hallucinate or refuse often even when the context is sufficient ([2411.06037](https://arxiv.org/abs/2411.06037)).
- **It fits.** With the app's own launch settings (`q8_0` cache, flash attention), the 27B at 32K context brought total GPU use to about 19.8 GB of 24.5 GB **[LOCAL]**. An embedder of 0.6–1.3 GB fits next to it.

**Proposal.**
1. `engine-host.ts`: set `OLLAMA_MAX_LOADED_MODELS=2`, and let the memory check in `engines.ts` count the embedder. Keep one *chat* model at a time in the scheduler.
2. `models.ts`: an `embeddingPrompts(modelId)` table with query and document formats per family. Use it in `rag.ts` for both sides, and store the embedder's name and format version with each index so a change triggers re-indexing.
3. `rag.ts`: raise or remove the `LIMIT 2000`, after timing the scan on a large folder, use Unicode word matching (`\p{L}\p{N}`), and put the final passages back in document and line order.
4. `rag.ts` gate: without a reranker, never treat "a vector was found" as grounded. Use the one-token check from 2.4 on the top passages ("does this passage help answer the question?") and fall back to term hits.
5. New `query-rewrite.ts`: when there are earlier turns, ask the loaded model for one standalone question (JSON, temperature 0.2 or the profile's floor, 80 tokens). Show the rewritten query in the receipt. On any failure use the raw message.

**How to measure.** Build a small retrieval set from real folders: 40 questions with the page that answers each, 15 of them phrased as follow-ups and 10 with no answer in the folder. Recall@8 and the false "grounded" rate are computed by code, with no judge. Run it with each change switched on and off.

**Risks.** A bad rewrite can lose the user's exact term, so also keep the raw question's keyword hits in the fusion. Re-indexing is needed once.

### 2.3 Give the report writer the right text

**Current state** ([`research.ts`](../../packages/server/src/research.ts), [`web-search.ts`](../../packages/server/src/web-search.ts)).
- **Each opened page is cut to its first 5,000 characters** (`research.ts:33` and `:245`), after `web-search.ts:64` already cut it to 12,000. On two 12 and 18 page papers that is the first 7% **[LOCAL]**: title, authors, abstract and the start of the introduction. Methods, results and limitations never reach the writer, yet the source list calls it a page that was read (`research.ts:81`).
- **Opening an arXiv result opens the abstract page, not the paper.** The result's address is the Atom `id` (`web-search.ts:150`), an `/abs/` link. Reading one returned 4,240 characters of page furniture and the same abstract the search had already delivered; the `/pdf/` address returned the paper **[LOCAL]**.
- **arXiv searches match any word.** `all:${query}` (`web-search.ts:143`) is read by arXiv as `all:first OR all:second …`, as its own reply shows. "small language model claim verification grounding" returned a 2020 paper on *speaker verification* among the top five **[LOCAL]**.
- **The search plan is made once.** Plan, gather and report run one time each, and nothing checks whether a sub-question was left unanswered.
- **Keyless OpenAlex is now rationed.** Requests without a key share $0.10 a day per network, against $1 a day with a free key ([OpenAlex docs](https://help.openalex.org/api-reference/authentication)). The app has no field for a key.

**Evidence for a second round.**
- Retrieving in stages beat even handing over all the ideal evidence at once, by up to 25.6 points, on a chemistry multi-hop set with eleven models ([2601.19827](https://arxiv.org/abs/2601.19827), abstract). The same study lists stopping at the wrong time as a remaining failure.
- Retrieve, verify, then retrieve again raised complete recall by at least 10% relative, with off-the-shelf retrievers too ([2602.18425](https://arxiv.org/abs/2602.18425), abstract).
- **Small models should not decide when to search.** They search less often than large ones, and "adaptive search strategies in SLMs often degrade performance" ([2604.04651](https://arxiv.org/abs/2604.04651), abstract). This supports the reasoning in [ADR-0017](../adr/0017-research-reports.md): keep the loop in code, with a fixed number of rounds.
- An 8B model that alternates drafting and deepening is reported to beat closed systems on report benchmarks, but it was trained for that loop ([2602.06540](https://arxiv.org/abs/2602.06540)). Prompting a general 8B to do the same is not what was tested.

**Proposal.**
1. Read the whole page (keep the 20 MB and time limits), split it with `buildContextualChunks`, and rank the pieces against the sub-question that found it, using the embedder or BM25 and the reranker if present. Give the writer the best passages up to the same budget, in document order, with page numbers for PDFs. `numberSources` already supports page labels for local PDFs; extend it to web PDFs so IEEE citations can name pages.
2. In `web-search.ts`, use the PDF link for arXiv results and join terms with `AND`, retrying with `OR` when fewer than three results come back.
3. Add an optional, sealed OpenAlex key next to the Brave key.
4. **One gap round.** After the first gather, ask the model for each sub-question: answered, partly, or not, and one new query for those not answered. The user approves the new queries exactly as today. Then write. Never more than one extra round.
5. Write the report section by section, each section seeing only its sub-question's passages, then a summary from the finished sections. This removes the 32,000-character limit on all sources together. Treat it as an experiment, not a given.

**How to measure.** Tests with the fake web server: a fact placed at character 20,000 of a page must reach the writer's prompt, and an arXiv result must be fetched as a PDF. For quality, take 10 questions with known key facts and count by code how many appear in the report with a citation to the right source.

**Risks.** More text from outside pages means more exposure to injected instructions. The writer still has no tools, which is the existing protection. The second round adds another approval step, so make it skippable.

### 2.4 Check that each claim is supported by its source

**Current state.**
- Summary checks compare figures and page numbers with the document ([`writing-checks.ts:178-207`](../../packages/server/src/writing-checks.ts)). A figure that is in the document but attached to the wrong thing passes.
- The IEEE check confirms that a cited source and page were provided ([`academic.ts:155-201`](../../packages/server/src/academic.ts)). It doesn't check that the page says what the sentence claims.
- The earlier research rejected self-review and said generative verifiers need a trained verifier model. Both points need updating.

**What has changed.**
- **Reading the probability of one answer token can match a purpose-built model.** A December 2026 study compared new "decision models" with the plain chat models they were built from, by reading the probabilities of the allowed answers in one pass. For every 4–12B base model tested (Qwen3.5-4B, Qwen3.5-9B, Gemma 4 12B), the plain reading was no worse than the large LLM judge within a 0.03 margin at selecting good data, at 49–229 ms per item. It also found that every scorer is overconfident, and that calibrating on about 100 labelled items fixes most of that ([2612.01182](https://arxiv.org/abs/2612.01182)). The task was judging data quality, not checking claims, so it is indirect evidence.
- **The engine supports it today.** Ollama's chat API returns `top_logprobs` ([docs](https://docs.ollama.com/api/chat)), confirmed on 0.40.11 **[LOCAL]**. The app asks for `logprobs` but keeps only the average ([`ollama.ts:253-279`](../../packages/providers/src/ollama.ts)).
- **[LOCAL]** 30 hand-written claims about the paper from 2.1 (16 true, 14 false, several of the false ones using real figures from the same page), each judged against one page by a single yes/no token:

| Model | False claims caught | True claims kept | Average time per claim |
|---|---|---|---|
| `qwen3.8:27b` | 14 of 14 | 16 of 16 | 2.0 s |
| `qwen3:8b` | 13 of 14 | 16 of 16 | 0.3 s |

  The claims were short and clean, and the right page was given, so this shows the method works, not how accurate it will be. The 8B's one miss came with a probability of 1.00, so a threshold would not have caught it.

- **Claim checking is an established small-model task.** A 770M checker matches GPT-4 on its authors' benchmark ([2404.10774](https://arxiv.org/abs/2404.10774)), and a 4B one scores 84.0% balanced accuracy on RAGTruth but 75.7% over the whole benchmark ([2510.00880](https://arxiv.org/abs/2510.00880)). About one verdict in four being wrong across domains is the realistic expectation.
- **Small models verify poorly from memory.** They struggle with checks that need recall or arithmetic, and improve when tools do that part ([2504.04718](https://arxiv.org/abs/2504.04718)). Keep figures and pages in code, and always show the checker the source text.

**This is not self-review.** The rejected idea was a model rereading its own answer with nothing new to go on ([2310.01798](https://arxiv.org/abs/2310.01798)). Here each claim is compared with a specific passage.

**Proposal.**
1. Add `topLogprobs` to `ChatRequest` and a `readOption()` helper that sends a question with fixed answers, asks for one token and returns a probability for each. Support it in both providers (llama.cpp has `n_probs`, [server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
2. New `claim-check.ts`: split the reply into sentences. For each, pick the passage by its citation or page marker, or otherwise by the best keyword match, and ask "does the passage fully support the claim?".
3. Use it after summaries with an attachment, academic replies and research reports. Below a threshold, ask for one repair that names the exact sentences and passages, and keep it only if fewer fail, as the existing checks do.
4. Show the result in the receipt as "12 of 14 statements supported" with the two open ones quoted. **Never claim the rest are verified.**
5. Collect the user's corrections of these verdicts and fit the two calibration numbers per model in `regulator.ts` once there are about 100.

**How to measure.** A fixed set of 150 claims from real documents, half of them altered by hand, scored by code: share of false claims caught, and share of true claims wrongly flagged. Ship it only if wrongly flagged claims stay below 10%.

**Risks.** False alarms teach people to ignore the check. Place the passage before the claim, so several claims on one page reuse the cache (2.1).

**Decision models are optional.** Ollama now serves models that return probabilities for fixed answers at `/v1/systemone`, from version 0.35.0 ([docs](https://docs.ollama.com/api/systemone), [guide](https://docs.ollama.com/capabilities/decision)). They could replace the loaded model in step 1, but not yet by default:
- None of the pages checked reports a grounding score. Tev1 runs with about 2,000 tokens of context, which is too short for a page plus a claim ([tev1](https://ollama.com/library/tev1)). Nimble v3 is non-commercial ([nimble-v3](https://ollama.com/library/nimble-v3)).
- As judges, eight of them were biased in three to eight of twelve tests, more than 2026 LLM judges ([2610.18122](https://arxiv.org/abs/2610.18122)). One open 8B model was at chance on hard judge benchmarks ([2610.07177](https://arxiv.org/abs/2610.07177)).
- If a user installs one anyway, the app will treat it as a chat model. `pickFastModel` takes the *smallest* generative model ([`models.ts:47-52`](../../packages/core/src/models.ts), used in [`Desk.tsx:241`](../../packages/web/src/components/Desk.tsx)), which would be the decision or OCR model. Exclude models by their reported capability before recommending either kind.

### 2.5 Make the benches able to detect a real change

**Current state.**
- The last writing change was measured on 4 cases with 3 runs each: 0.929 before, 0.915 after. That is roughly 60 yes/no verdicts per side, going by the length of the sample checklists. With pass rates near 0.92 the standard error of the difference is about 0.05 even if the verdicts were independent, and they are not. The test could not have detected an improvement of 5 points, and with 93% already passing there was little room to show one.
- **The Writing Bench doesn't run the app.** It sends its own short system prompt and the material straight to the model ([`writing-bench.ts:231-261`](../../packages/server/src/writing-bench.ts) and `:307`). [ADR-0020](../adr/0020-writing-checks-in-chat.md) says so on purpose. It can therefore compare models, but not a change to directives, checks, retrieval or document reading.
- It stores one answer per run and compares only the latest ones (`writing-bench.ts:190-195`). There are no repeats, intervals or paired tests.
- **The optimiser accepts noise.** The Horologist compares up to 12 candidates with one stored baseline at p < 0.1 each, and counts repeats of the same case as independent ([`horologist.ts:30`](../../packages/server/src/horologist.ts), `:53-70`, `:159`, `:186`). Simulating candidates that change nothing, with cases of random difficulty, 12 cases and 3 repeats, at least one was declared a real gain in about 21% of runs with 6 candidates and 30% with 12.

**Evidence.**
- Compare the same questions pairwise, group related verdicts, repeat answers, and calculate beforehand how small a difference the test can see ([2411.00640](https://arxiv.org/abs/2411.00640)). Grouping matters: in that paper's real example, ignoring it understated the error by up to three times.
- In paired comparisons, randomness between answers to the same question is usually larger than the differences between questions, so repeats buy a lot of precision ([2512.21326](https://arxiv.org/abs/2512.21326)).
- Repeats don't replace cases when the aim is to generalise to new documents.

How many independent paired yes/no verdicts are needed for an 80% chance of detecting a gain (two-sided 5%, standard formula):

| True gain | Share of verdicts that differ between versions | Pairs needed |
|---|---|---|
| 5 points | 10% | 312 |
| 10 points | 15% | 116 |
| 15 points | 25% | 85 |

Verdicts on the same answer are related, so the real need is higher. **The practical target is to detect gains of 10 points or more and not to claim smaller ones.**

**Proposal.**
1. Add a "run through the app" mode: the case goes through the chat or research service with a named set of switches (`directives`, `claimCheck`, `queryRewrite`, `wholeDocument`), so two versions of the *app* are compared on one model.
2. Prefer checks that code can make. For each real document, list 10 facts that must appear and 5 traps that must not. Ten documents give 100 fact verdicts without a judge.
3. Repeat each case 3–5 times per version, average within the case, and report the paired difference with an interval from resampling *cases*. Show three outcomes: better, worse, can't tell.
4. Drop items that every version passes or fails. They add cost and hide changes.
5. For style, use the blind A/B choice on paired outputs of two versions, not only two models (`writing-bench.ts:399` refuses pairs from the same model). Thirty choices can show a strong preference: 21 of 30 is significant at the two-sided 5% level, 20 is not.
6. In the Horologist, average repeats within a case, divide the threshold by the number of candidates, and confirm the winner on a fresh run of cases not used to choose it.
7. Send a `seed` with bench requests. `ChatRequest` has no such field ([`schemas.ts:280-297`](../../packages/core/src/schemas.ts)).

**Risks.** Real documents and emails as test cases are private. Keep them in the local database, as now, and never in the repository.

### 2.6 A dedicated OCR model, also for tables

**Current state.**
- OCR uses the *smallest* installed vision model ([`ocr.ts:29-41`](../../packages/server/src/ocr.ts)). With only `qwen3.8:27b` installed, which has vision, that is the 27B.
- Only pages with almost no text layer are read this way ([`pdf.ts:19`](../../packages/server/src/pdf.ts)). Tables in ordinary PDFs go through plain text extraction, which keeps no cell structure ([`pdf.ts:57-64`](../../packages/server/src/pdf.ts)): an empty cell disappears and the values after it shift left.

**Evidence.**
- GLM-OCR has 0.9B parameters and an MIT licence, and scores 94.6 on OmniDocBench 1.5 [vendor] ([card](https://huggingface.co/zai-org/GLM-OCR)). Qwen reports 91.1 for Qwen3.8-27B on the same benchmark [vendor] ([card](https://huggingface.co/Qwen/Qwen3.8-27B)). GLM-OCR's score belongs to a pipeline with a separate layout model, so the model alone on a full page may do worse.
- Ollama offers it at 1.8 GB (`q8_0`) and 2.7 GB ([tags](https://ollama.com/library/glm-ocr)). It expects short task prompts such as `Text Recognition:` and `Table Recognition:`, not the app's long instruction ([`ocr.ts:19-24`](../../packages/server/src/ocr.ts)).
- **How much better parsing helps is limited.** Across six PDF parsers, retrieval MRR ranged from 0.588 to 0.646 on prose questions and 0.758 to 0.807 on table questions, with the table-aware parser best on tables ([2604.12047](https://arxiv.org/abs/2604.12047), Table 7). pdf.js was not tested.

**Proposal.**
1. A prompt per OCR model family in `ocr.ts`, and an OCR role in the catalogue. Prefer a dedicated OCR model over "smallest".
2. Flag likely table pages from the positions pdf.js already returns (several lines sharing the same column positions), and offer "Read tables with the OCR model" for an attachment. Keep it on request: it takes time, and OCR can misread digits.
3. Compare the digits in the OCR table with the page's text layer, and mark any number that appears in only one of them.

**How to measure.** Twenty table pages, with cell values typed by hand for five of them; count the questions answered correctly with plain text and with OCR text.

### 2.7 Learn from the user's edits

**Current state.**
- Rules are saved only when the user types one while denying or editing a step ([`delegation.ts:581-590`](../../packages/server/src/delegation.ts), `:707-720`). They belong to one folder, are matched by shared words ([`task-store.ts:309-326`](../../packages/server/src/task-store.ts)), and only delegated tasks use them. Chat doesn't.
- When the user edits a draft email before approving it, the app has both versions at hand and keeps no lesson from the difference.

**Evidence.**
- Inferring a short preference from past edits and reusing those from the most similar situations gave the lowest editing effort on email and summary tasks, with a *simulated* user and GPT-4 [large] ([2404.15269](https://arxiv.org/abs/2404.15269)).
- A follow-up that checks inferred preferences against several samples improved on it by 33%, and was tested with Qwen2.5 7B as well. Combining descriptions with plain examples gave up to 9% over examples alone ([2505.23815](https://arxiv.org/abs/2505.23815), abstract).
- **Memory also does harm.** Across 18 models, stored memories leaked into unrelated topics in a median of 53% of test cases ([2602.01146](https://arxiv.org/abs/2602.01146)). Across 12 models, 35–49% of statements about the user went beyond the evidence ([2608.04570](https://arxiv.org/abs/2608.04570)).

**Proposal.**
1. Store the pair (draft, what the user approved) for email drafts and accepted suggested edits, with the kind of text and recipient type. Never from sensitive folders.
2. For a new draft of the same kind, show the model the two most similar pairs as examples. Examples first; inferred rules only as suggestions the user accepts.
3. One screen that lists everything stored, with delete.

This stays within the earlier rejection of self-editing memory: the user's own action creates each entry, and nothing is inferred silently.

**How to measure.** Edit distance between draft and approved text, as a share of the length, per month and kind. It needs no judge, and it is the result the user cares about.

### 2.8 Give delegated tasks the folder index

**Current state.** Delegated steps have `fs_search` (a pattern search) and `fs_read`, but nothing in `delegation.ts` or `tools.ts` calls the index. Only chat ([`chat.ts:279`](../../packages/server/src/chat.ts)) and research reports ([`research.ts:186`](../../packages/server/src/research.ts)) do. A task such as "find what my papers say about X" must guess exact words.

**Evidence.** Giving the model search, open and find tools instead of one fixed retrieval was the largest single factor in one enterprise system [large] ([2605.05538](https://arxiv.org/abs/2605.05538), abstract). A second system found keyword search, semantic search and reading a chunk to be enough ([2602.03442](https://arxiv.org/abs/2602.03442), abstract). The warning in 2.3 about small models steering their own search applies here too.

**Proposal.** One read-only tool, `folder_search(question)`, in `tools.ts`. It returns up to five passages with `file#page` references and the gate status, so `fs_read` can open the right place. Not available in sensitive folders, which are never indexed.

**How to measure.** Ten pinned research tasks on a folder of PDFs, with and without the tool: task success, and tool calls per task.

### 2.9 Refresh the model catalogue

**Current state.** [`catalog.ts:26-136`](../../packages/core/src/catalog.ts) has no reranker and no OCR entry. Its "Ultra-Fast MoE" is Qwen3-30B-A3B. [`llamacpp-presets.ts:33`](../../packages/core/src/llamacpp-presets.ts) recommends a reranker, but the catalogue doesn't list one.

**Checked candidates (2026-12-18).**

| Model | Licence | Download | Verdict for 24 GB |
|---|---|---|---|
| Qwen3.8-27B (current flagship) | Apache-2.0 | 18 GB ([tags](https://ollama.com/library/qwen3.8/tags)) | **Keep.** Nothing found clearly beats it at this size |
| Gemma 4 26B-A4B | Apache-2.0 | 16 GB QAT, 18 GB Q4_K_M ([tags](https://ollama.com/library/gemma4/tags)) | **Candidate to replace Qwen3-30B-A3B** as the fast MoE. 82.6% MMLU-Pro and 77.1% LiveCodeBench v6 [vendor] ([card](https://huggingface.co/google/gemma-4-26B-A4B-it)). Weak at long context: 44.1% on MRCR at 128K |
| Inkling 2 Mini (2026-11-20) | Apache-2.0 plus a use policy | 19–20 GB ([tags](https://ollama.com/library/inkling-2-mini)) | **Wait.** Level with Qwen3.8-27B on an aggregate index, but hallucinates more (non-hallucination rate 63.4% against 71.4%), and its card recommends 32 GB [vendor] ([card](https://huggingface.co/thinkingmachines/Inkling-2-Mini)). Ollama's page names only Mac and DGX Spark |
| Qwen4-35B-A3B (2026-12-03) | Apache-2.0 | 37 GB at Q4_K_M ([tags](https://ollama.com/library/qwen4/tags)) | **Doesn't fit.** 20B of its parameters are an n-gram table ([card](https://huggingface.co/Qwen/Qwen4-35B-A3B)); whether that part can stay in system memory at useful speed is an open question |
| Qwen3.6-35B-A3B | Apache-2.0 | 23 GB ([tags](https://ollama.com/library/qwen3.6/tags)) | Too large once the context is added |
| EmbeddingGemma 2 (2026-09-14) | Apache-2.0 | 0.3–1.3 GB ([tags](https://ollama.com/library/embeddinggemma-2)) | **Add as an option.** The 270M text-only version is the cheapest way to turn on hybrid search. It scores 61.4 on multilingual MTEB against 64.3 for Qwen3-Embedding-0.6B [vendor, separate cards] |
| Qwen3-Reranker-0.6B | Apache-2.0 | [GGUF by ggml-org](https://huggingface.co/ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF) | **Add**, for llama.cpp. Set its instruction to the task; the card reports 1–5% from that ([card](https://huggingface.co/Qwen/Qwen3-Reranker-0.6B)) |
| GLM-OCR | MIT | 1.8–2.7 GB | **Add** (2.6) |

**Check the reranker thresholds.** The gate treats a score of 0.5 as grounded ([`rag.ts:39-40`](../../packages/server/src/rag.ts)). None of the relevance models in a November 2026 study gave calibrated probabilities. For one, only 66% of the pairs it scored above 0.9 were relevant, and a two-parameter correction removed much of the error ([2611.11480](https://arxiv.org/abs/2611.11480)). Qwen3-Reranker was not among them. Use the retrieval set from 2.2 to set these two numbers.

### 2.10 Better reading of long documents

**Current state.**
- Any attachment over 5,000 estimated tokens, about 3 pages of a paper, is split for every model ([`rag.ts:52`](../../packages/server/src/rag.ts), `:667-677`), whatever the context size. The model then never sees the document, only extracts of at most 600 tokens per part ([`chat.ts:326`](../../packages/server/src/chat.ts)).
- Splitting is by character count, so it cuts sentences and pages. On two papers, 5 of 6 parts started in the middle of a page **[LOCAL]**, so their first lines had no page label.
- The instruction asks for facts "that help answer the user's question". For "summarise this paper" there is no question to filter by, and a part that hits the 600-token limit is cut without a warning.
- Academic mode loses page checking for split documents (`chat.ts:348`, `pagesKnown`).

**Evidence.** It is mixed, and the local check found no gain, which is why this is last.
- **[LOCAL]** Twelve factual questions on the 12-page paper, scored by code (temperature 0, one run each):

| Model | Whole document | Split and extracted (as now) | Average time per question, whole / split |
|---|---|---|---|
| `qwen3.8:27b` | 12 of 12 | 12 of 12 | 54 s / 51 s |
| `qwen3:8b` | 8 of 12 | 8 of 12 | 21 s / 20 s |

  Reading the document whole did **not** improve factual answers on either model, and cost the same time. Choosing the larger model did far more than changing how the document is read. With the split version the 8B mixed up figures from different tables and added unrelated numbers together.

- Giving models the whole text generally beat chunk-based retrieval for question answering, though not for every type of question ([2501.01880](https://arxiv.org/abs/2501.01880), abstract).
- Summaries are less faithful to the middle of a long input ([2410.23609](https://arxiv.org/abs/2410.23609)). Merging part-summaries amplifies hallucinations, and giving the merge step text from the source fixes part of it ([2502.00977](https://arxiv.org/abs/2502.00977), Llama 3.1, inputs above 100K tokens).
- Splitting does help small models with long contexts ([2502.15964](https://arxiv.org/abs/2502.15964)), but there a large hosted model wrote the final answer [large].

**Proposal.**
1. Offer the main model when a document is attached to a chat that uses the small one. The catalogue currently recommends `qwen3:8b` for summarisation ([`catalog.ts:85`](../../packages/core/src/catalog.ts)).
2. When splitting, cut at page boundaries and repeat the `[page N]` label. Use a different instruction for summaries: main claims, numbers, methods and limits of this part, with pages.
3. Before the final answer, add the original text of the few passages the extracts point to, so the model writes from the source rather than from notes.
4. Say in the receipt when a part's extract was cut at the limit.
5. Test reading whole when the document fits the model's working context (32K for models above 10B, so papers up to roughly 15 pages). Even with equal answers it has two advantages: follow-up questions become almost free (2.1), and page citations can be checked. If it is no worse on summaries, make it the default for the 27B.

**How to measure.** The fact-and-trap set from 2.5, on documents of 5, 15 and 40 pages, for both models and both ways of reading.

**Risks.** Reading whole needs a 32K window, which the app already uses by default when memory allows ([`engines.ts:312-326`](../../packages/server/src/engines.ts)). On a busy GPU the window steps down, and the rule must follow it.

---

## 3. What changes in the earlier research

| Earlier statement ([flagship-research.md](flagship-research.md)) | Now |
|---|---|
| Draft-model speculative decoding costs VRAM the 27B can't spare, and Ollama's CUDA support is unverified (2.7, section 7) | **Overturned for this model.** The draft head is part of the model (MTP). With the installed `qwen3.8:27b` on Ollama 0.40.11 and CUDA, drafting was already on, with about 69% of drafted tokens accepted over the 27B runs logged, inside the 19.8 GB total **[LOCAL]**. llama.cpp has `--spec-type draft-mtp` ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md), [PR 22673](https://github.com/ggml-org/llama.cpp/pull/22673)). Nothing to build for Ollama; for llama.cpp, add it to the launch presets |
| 24 GB can't hold the 27B at 32K plus another useful model (section 7) | **Still true for a second chat model, not for a small helper.** About 4.6 GB was free in the same run, enough for an embedder or OCR model |
| Generative verifiers need a trained verifier model (section 7) | **Softened.** Reading one answer token from the loaded model is a usable scorer (2.4) |
| Late chunking needs token-level embeddings that no documented endpoint exposes (section 7, unverified) | **Corrected.** llama.cpp's `/embeddings` returns per-token vectors with `--pooling none` ([README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)). Still not recommended (section 4) |
| No official rerank endpoint in Ollama (4.4) | Still true: [issue 3368](https://github.com/ollama/ollama/issues/3368) and [issue 14172](https://github.com/ollama/ollama/issues/14172) are open |

**Recommended earlier and still not built** (checked in the code): embedding-based routing of MCP tools ([`mcp.ts:105-119`](../../packages/server/src/mcp.ts) is still keyword overlap) and worked examples for the planner and report prompts (3.3). Neither rises above the list in section 1. "Remember this" for chat (5.5) is covered by 2.7.

---

## 4. Considered and rejected

| Idea | Why not |
|---|---|
| Best-of-N or self-consistency for writing, email and summaries | Voting needs short answers that can be compared. For free text the gain depends on the selector, and verifiers do best *combined* with voting on problems with one right answer ([2510.14913](https://arxiv.org/abs/2510.14913), tested on AIME). N drafts on one GPU cost N times the wait. Spend that on checking one draft against its source (2.4). The earlier advice stands: N=3 for short extractable answers only |
| Several query variants per search | Made results worse with a 7B rewriter ([2605.12028](https://arxiv.org/abs/2605.12028)) and better with large hosted models ([2603.10524](https://arxiv.org/abs/2603.10524)). Start with one rewrite |
| A free agent loop for research | Small models stop too early or drift ([2604.04651](https://arxiv.org/abs/2604.04651)). One fixed extra round gives most of the benefit and keeps approvals simple |
| A cascade from a small judge to a larger one | Decision models and LLM judges make the same mistakes: over 85% of LLM verdicts repeated the decision model's most confident errors, and cascades gained at most 2.7 points ([2609.29769](https://arxiv.org/abs/2609.29769)) |
| A decision model as the Writing Bench judge | More biased than current LLM judges, especially by emotional tone ([2610.18122](https://arxiv.org/abs/2610.18122)), which matters for emails |
| Navigating documents with a decision model instead of an index | Strong results, but the main ones use a closed hosted model ([2610.35868](https://arxiv.org/abs/2610.35868)) |
| Late chunking | Possible now (section 3), but it needs a second engine and custom pooling code. Contextual headers and neighbouring chunks are cheaper, and no local evidence shows a gap |
| Recursive language models (the model writes code to explore a long text) | Large gains, but the 8B result needed extra training ([2512.24601](https://arxiv.org/abs/2512.24601)). Look again when a trained model has an official GGUF |
| Small models trained only for grounded answers | Promising for refusing and quoting ([2606.00683](https://arxiv.org/abs/2606.00683), 0.6–1.7B). But they would write the reply, where the 27B is clearly better |
| Automatic memory from chats | The harm figures in 2.7. Keep memory tied to a visible user action |

---

## 5. Open questions that need a local measurement

1. **Claim checking on real documents.** Does the one-token check stay under 10% false alarms on the user's own PDFs, and does a repair that names the sentence fix the claim or only delete it?
2. **Whole or split, for summaries.** The check in 2.10 asked factual questions on one paper. Coverage of a summary, and documents of 40 pages or more, are untested.
3. **Rewriting with the installed models.** The published gains come from fine-tuned rewriters or larger models. How much of them does a prompted 8B or 27B keep?
4. **Thinking for reports and workers.** Research planning and writing, and delegated steps, always run with thinking off ([`research.ts:130`](../../packages/server/src/research.ts), [`delegation.ts:904`](../../packages/server/src/delegation.ts)). No source was found that settles this for grounded writing with 8–27B models. Test it with the switches from 2.5.
5. **The automatic effort choice.** It looks for maths and programming words ([`cognition.ts:31-44`](../../packages/core/src/cognition.ts)), so "Which of these two offers should I accept and why?" gets no thinking at all **[LOCAL]**. Is that worse in practice?
6. **Embedder next to the 27B.** Does the pair stay within memory with a browser and the 3D view open, or should the embedder run on the CPU?
7. **GLM-OCR on full pages** without its layout model, through Ollama on Windows.
8. **Qwen4's n-gram table in system memory** on Windows.


---

## 5a. What was built, and what building it showed (2026-12-18)

All ten recommendations are in the app: 2.1 and 2.10 in ADR-0021, 2.2 and 2.4 in ADR-0022, 2.3 and 2.8 in ADR-0023, 2.5 in ADR-0024, 2.6 in ADR-0010, 2.7 in ADR-0025, 2.9 in the catalogue. Line references above are to the code before that work.

Corrections from measuring the finished code:

- **The claim check from 2.4 didn't work as proposed.** With the cited page alone, and the whole document in front to reuse the cache, it accepted only about half of 24 statements from two real summaries. The short hand-written claims in 2.4 had hidden this. With the cited pages plus the best keyword matches, and no document in front, it accepts 23 of 24 and still catches 40 of 40 labelled false claims with the 27B, 37 of 40 with the 8B.
- **The cache survives unrelated calls.** After six other prompts, 12,231 of 12,743 document tokens were still reused on Ollama 0.40, so helper calls don't need to share the document's prefix.
- **Scanning every stored vector is cheap.** 50,000 vectors of 1,024 numbers take about 35 ms, so the 2,000 limit in 2.2 is gone.

Still not measured: folder search with an embedding model (none was installed), GLM-OCR, section-by-section reports, and whether reading a document whole gives better summaries.

---

## 6. Sources

**Engines**
- Ollama releases (v0.40.15–v0.40.24): https://github.com/ollama/ollama/releases
- Ollama chat, embed and System One APIs: https://docs.ollama.com/api/chat · https://docs.ollama.com/api/embed · https://docs.ollama.com/api/systemone
- Ollama decision guide: https://docs.ollama.com/capabilities/decision
- Ollama FAQ (loaded models, cache types): https://docs.ollama.com/faq
- Ollama rerank requests: https://github.com/ollama/ollama/issues/3368 · https://github.com/ollama/ollama/issues/14172
- llama.cpp server README: https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- llama.cpp MTP support: https://github.com/ggml-org/llama.cpp/pull/22673

**Search services**
- OpenAlex keys and limits: https://help.openalex.org/api-reference/authentication
- arXiv API, behaviour observed directly at `export.arxiv.org/api/query`

**Model cards and library pages**
- Qwen3.8-27B: https://huggingface.co/Qwen/Qwen3.8-27B · https://ollama.com/library/qwen3.8/tags
- Qwen4-35B-A3B: https://huggingface.co/Qwen/Qwen4-35B-A3B · https://ollama.com/library/qwen4/tags
- Qwen3.6: https://ollama.com/library/qwen3.6/tags
- Gemma 4 26B-A4B: https://huggingface.co/google/gemma-4-26B-A4B-it · https://ollama.com/library/gemma4/tags
- Inkling 2 Mini: https://huggingface.co/thinkingmachines/Inkling-2-Mini · https://ollama.com/library/inkling-2-mini
- Qwen3-Embedding-0.6B: https://huggingface.co/Qwen/Qwen3-Embedding-0.6B
- Qwen3-Reranker-0.6B: https://huggingface.co/Qwen/Qwen3-Reranker-0.6B · https://huggingface.co/ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF
- EmbeddingGemma 2: https://huggingface.co/google/embeddinggemma-2 · https://ollama.com/library/embeddinggemma-2
- GLM-OCR: https://huggingface.co/zai-org/GLM-OCR · https://ollama.com/library/glm-ocr
- Decision models: https://ollama.com/library/tev1 · https://ollama.com/library/nimble-v3

**Papers read in the body for the figures cited**
- Retrieval and PDFs: 2504.11704 · 2603.10524 · 2604.12047 · 2605.12028
- Scoring and judging: 2611.11480 · 2612.01182
- Evaluation statistics: 2411.00640 · 2512.21326

**Papers read as abstracts**
- Retrieval and reading: 2410.23609 · 2411.06037 · 2501.01880 · 2502.00977 · 2502.15964 · 2506.03989 · 2512.24601 · 2610.35868
- Research loops and agents: 2601.19827 · 2602.03442 · 2602.06540 · 2602.18425 · 2604.04651 · 2605.05538
- Checking and judging: 2310.01798 · 2404.10774 · 2504.04718 · 2510.00880 · 2510.14913 · 2606.00683 · 2609.29769 · 2610.07177 · 2610.18122
- Preferences and memory: 2404.15269 · 2505.23815 · 2602.01146 · 2608.04570

All arXiv numbers resolve at `https://arxiv.org/abs/<id>`.
