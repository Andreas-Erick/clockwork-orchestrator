# Clockwork Orchestrator: compensating for the gap to frontier models

Date: 2026-12-19. This builds on [`local-intelligence-research.md`](local-intelligence-research.md), [`flagship-research.md`](flagship-research.md) and [`design-research.md`](design-research.md). Those notes look at the pipeline piece by piece. This one asks the question across the whole app: where are local models weaker, what makes up for it, and what can't be made up for?

The question: **local models are not as smart as frontier models. What compensates for that in inbox triage, PDF summaries, research, writing and IEEE academic writing?**

Ground rules:
- Code references are to `main` at `dcbb99b`. Each "present" or "missing" was checked in the code. Nothing was run on the machine for this report.
- Sources are primary: papers, model cards, official docs, source code, first-party benchmark pages. Section 8 says which papers were read only as abstracts.
- **[vendor]** marks a result reported by whoever made the model or product. **[large]** marks a result obtained mainly with large hosted models that may not carry over to 4–35B ones. **[chart]** marks a benchmark figure read from the data behind a chart, not from the visible text of the page. **Unverified** marks a claim that could not be confirmed at its source.
- **The benchmark figures are optimistic for this app.** They come from models served by hosted providers, usually at the highest thinking setting. The app runs 4-bit models with short thinking limits. Quantised models often struggle with instruction following and hallucination detection, and small ones can lose a lot at 4 bits ([2409.11055](https://arxiv.org/abs/2409.11055), abstract).

---

## 1. Executive summary

**The gap is not the same size everywhere.** It is small when the answer is in a document the model is given. It is very large when the model must know the fact itself, recognise its own mistakes, or work alone for many steps. What helps follows from that: give the model the source, let code check what code can check, keep tasks short, and let the user decide. The app already does most of this.

**More attempts don't make a model more truthful.** Voting and repeated sampling help only where something other than the model can tell a right answer from a wrong one.

| # | Recommendation | Expected gain | Evidence | Effort | VRAM / latency cost | Helps |
|---|---|---|---|---|---|---|
| 1 | **Treat Ollama cloud models as hosted**: never pick them automatically, label them, refuse them in sensitive folders | Protects the local promise. No quality gain | Strong (code and docs), not tested | S | None | All |
| 2 | **Make the benches able to measure thinking, guessing and the Lab's claims** | Indirect; 3, 4 and 5 need it | Strong (code) | S–M | Bench time | All |
| 3 | **Let Auto think when a document or several sources are in play**, if the bench confirms it | Medium for questions that combine passages. None expected for plain lookups | Medium: independent, large, but unquantised and partly contradicted | S | Up to 2,048 extra tokens per answer | PDF, research, academic |
| 4 | **Say when an answer rests on the model's memory alone**, and offer to look it up | High for wrong facts taken on trust | Strong for the gap, medium for the remedy | S | None | Chat, research, writing |
| 5 | **Inbox triage from the user's own labels**: a small classifier in plain code next to the model | Medium, for sorting only | Medium: two linked studies of one inbox | M | None; under 1 ms per email in the study | Inbox |
| 6 | **Compare Muse Glimmer 1.5 with Qwen3.8-27B, and warn about Gemma 4's guessing** in the catalogue | Unknown until measured | Medium: independent, one day old | S | 19 GB download, same class as today | All |
| 7 | **"Start again with everything stated"** for long back-and-forth writing | Low–Medium | Medium [large] | S | One short call | Writing, email |

S = days, M = 1–2 weeks for one developer.

**Do 1 first.** It is a privacy defect, not a quality idea, and it is small. Then 2, because 3 should not ship on published figures alone. 4 can go in parallel.

**Nothing worth adding** was found for answer voting, model debate, a hosted helper with automatic redaction, or fine-tuning (section 6).

---

## 2. Where the gap really is

### 2.1 The same models, task by task

All figures in this table were measured by Artificial Analysis with one method for every model. "Local" is the installed flagship, Qwen3.8-27B at its highest thinking setting ([page](https://artificialanalysis.ai/models/qwen3-8-27b)), unless another model is named. "Frontier" is Claude Fable 5.2 at its highest setting ([page](https://artificialanalysis.ai/models/claude-fable-5-2)).

| Ability | Test | Local | Frontier | Gap |
|---|---|---|---|---|
| Reasoning over about 100,000 tokens of documents | AA-LCR | 82.0% | 83.3% | **Almost none** |
| Professional questions on long PDFs, every criterion met | GDP.pdf | 44.4% (Muse Glimmer 1.5, 30B, [page](https://artificialanalysis.ai/models/muse-glimmer-1-5)); 31.4% (Qwen4-35B-A3B, [page](https://artificialanalysis.ai/models/qwen4-35b-a3b)) | 43.6% | **None to moderate.** The best score on the [test's page](https://artificialanalysis.ai/evaluations/gdp-pdf) is 50.6% |
| Synthesis over scattered medical records | MLCR-AA | 22.8% | 43.9% | Large |
| Expert questions, half of them knowledge | HLE-Diamond | 15.3% | 80.2% | **Very large** |
| Recalling facts without sources | AA-Omniscience accuracy | 17.3% | 79.1% | **Very large** |
| Office tasks with files and tools | GDPval-AA (Elo) | 1430 | 1833 | Large |
| Long unattended terminal work | Terminal-Bench 4.1 | 5.6%; 34.8% (Muse Glimmer 1.5) | 61.6% | Very large, and moving fast |
| A personal assistant's day: calendar and emails, right five times out of five | AA-CalendarBench | 0.0% | 84.6% | **Very large** |

The long-document test asks 100 questions, each over several long documents that are given in full ([methodology](https://artificialanalysis.ai/methodology/intelligence-benchmarking)). The assistant test counts a scenario only when all five runs pass, with 13 scenarios in all ([page](https://artificialanalysis.ai/evaluations/aa-calendarbench)), so 0.0% means "never reliable", not "never right".

**Summaries show no gap, or a reversed one.** Vectara counts unsupported statements in summaries of over 7,700 articles, using its own detector. Lower is better ([leaderboard, 2026-11-30](https://github.com/vectara/hallucination-leaderboard)):

| Model | Summaries with unsupported content | Average length |
|---|---|---|
| Qwen3-8B | 4.8% | 84 words |
| Gemma 4 26B-A4B | 5.2% | 67 words |
| GPT-6 Astra | 8.7% | 149 words |
| Qwen3.6-27B | 9.9% | 108 words |
| Claude Opus 5.5 | 9.9% | 192 words |

Small models write shorter summaries, so they have fewer chances to be wrong. The test does not measure what a summary leaves out. Qwen3.8-27B is not listed.

### 2.2 Knowing less, and not knowing it

AA-Omniscience also shows what a model does when it doesn't know. Its net score is the share of right answers minus the share of wrong ones ([paper](https://arxiv.org/abs/2511.13029)), so the two can be separated:

| Model | Right | Wrong | No or partial answer |
|---|---|---|---|
| Claude Fable 5.2 (max) | 79% | 12% | 8% |
| Qwen3.8-27B, thinking at the highest setting | 17% | 24% | 59% |
| Qwen3.8-27B, thinking low [chart] | 18% | 40% | 42% |
| Qwen3.8-27B, thinking off [chart] | 9% | 16% | 75% |
| Muse Glimmer 1.5 | 21% | 27% | 52% |
| Gemma 4 26B-A4B | 18% | **70%** | 11% |
| Gemma 4 12B [chart] | 16% | **68%** | 16% |

Wrong and unanswered shares are calculated for this report from the published accuracy and net score.

Three things follow:
- **Local models recall about a fifth of these facts; the best frontier model recalls about four fifths.** Accuracy rises with model size ([2511.13029](https://arxiv.org/abs/2511.13029)), so a better prompt won't close this.
- **Whether a model guesses or admits it doesn't know differs more between local models than size suggests.** Gemma 4 gets about as many right as Qwen3.8, and about three times as many wrong.
- **Thinking doesn't fix it, and the effect differs by model.** With thinking low, Qwen3.8 answers more and is wrong far more often than with thinking off. A study of 14 reasoning models, Qwen3-8B and 14B among them, found that *longer* thinking gave no consistent gain on recall and mostly changed how willing the model was to answer. But in the same study, switching thinking *on* cut hallucinations for Qwen3-8B by 47% on one fact test ([2509.06861](https://arxiv.org/abs/2509.06861)).

### 2.3 Producing a right answer is closer than recognising one

A Microsoft Research study split the gap between 9B models and a much larger open model into three parts ([2610.39006](https://arxiv.org/abs/2610.39006), terminal tasks):

| Part | Finding |
|---|---|
| Can it solve the task at all? | The gap fell from 17.7 points with one attempt to 8.0 points with 32 |
| Can it pick the right attempt out of 32? | The 9B models recovered 28–31% of the possible gain, the larger model 53% |
| Does it know beforehand whether it will succeed? | The 9B base model overestimated itself by 38 points, the larger one by 13 |

The kinds of failure were the same for both sizes: repeated steps, weak checking, ignoring the instructions. Small models made them more often.

**This is the main reason to let code or the user do the checking.** It also limits what the app's confidence signal can do (section 3.5).

### 2.4 How fast the gap moves

In August 2025, Epoch AI estimated that models fitting on one consumer GPU matched the frontier of 6 to 12 months earlier. It warned that small models are more often tuned to benchmarks, so the real lag is probably longer ([Epoch AI](https://epoch.ai/data-insights/consumer-gpu-model-gap)). Muse Glimmer 1.5, released yesterday, scores 34.8% on a test where the current flagship scores 5.6%. **Replacing the model can beat months of work around it**, which is why recommendation 6 and the benches matter.

### 2.5 What this means for each use

| Use | What it needs most | Gap | So |
|---|---|---|---|
| PDF summaries | Staying with the given text | Small | Local is good enough. Check completeness, not only errors |
| Questions about one document | Finding and combining passages | Small with the 27B | Local is good enough for lookups. See 3.1 for combining |
| Academic writing from given sources | Same, plus following format rules | Small to moderate | Keep code checks on citations |
| Research, local and web | Sources, coverage, knowing what is missing | Large without sources, moderate with them | Never answer from memory |
| Inbox triage | Judging what matters to *this* user | Not about intelligence | Learn from the user's labels (3.3) |
| Email and prose | Tone, following stated limits | Not settled by any source found | Use blind choices in the Writing Bench |
| Delegated tasks | Reliability over many steps | Very large | Short steps, checks and approvals, as now |

No primary source was found that compares small and frontier models on email drafting or academic prose with human judges.

---

## 3. What compensates, and what it costs

### 3.1 More compute at answer time

**Thinking helps most when the answer is in the prompt. For recall the evidence is mixed (2.2).** Artificial Analysis ran the same models with and without thinking:

| Test | Model | Off | Low | Highest |
|---|---|---|---|---|
| Long-document reasoning (AA-LCR) | Qwen3.8-27B [chart] | 69% | 77% | 82% |
| | Gemma 4 26B-A4B [chart] | 42% | – | 66% |
| | Qwen3.5-9B [chart] | 46% | – | 70% |
| Professional PDFs (GDP.pdf) | Qwen4-35B-A3B [chart] | 13% | – | 31% |
| Following exact instructions (IFBench) | Qwen3.5-9B [chart] | 38% | – | 67% |
| Medical records (MLCR-AA) | Qwen3.8-27B [chart] | 10% | 8% | 23% |

The first five rows favour thinking by a wide margin. The last one doesn't: low thinking gave nothing. There is more evidence against:
- With a shared limit for thinking and answer, Qwen3 models did no better with thinking than without on two maths sets at any limit up to 2,048 tokens, because the thinking crowded out the answer. Giving the answer its own budget recovered it ([2605.07686](https://arxiv.org/abs/2605.07686)). The app already separates them: at the limit it stops the thinking and asks for the answer in a new call.
- For summaries, more thinking "does not reliably improve summarization and can even reduce factual consistency" ([2512.03503](https://arxiv.org/abs/2512.03503), abstract) [large].
- On Alibaba's servers, the wait for Qwen3.8-27B's first answer word rose from 4.4 s with thinking off to 13.8 s at low and 68 s at the highest setting ([page](https://artificialanalysis.ai/models/qwen3-8-27b)). A laptop will be slower.

**Voting only works with something to check against.**
- Across five open models from 4B to 235B and five benchmarks, polling gave no consistent gain in truthfulness even at 25 times the cost, because the errors are correlated ([2603.06612](https://arxiv.org/abs/2603.06612)).
- With models of 2B to 3B, voting gained 10 to 29 points on maths but at most 0.3 judge points on free text, because the samples nearly all said the same thing ([2611.02208](https://arxiv.org/abs/2611.02208), abstract).
- On models of 1B or less, voting turned 3–10.5% of correct answers into wrong ones ([2611.11201](https://arxiv.org/abs/2611.11201), abstract).

**Repairing after a check from outside** remains the best use of a second call. It is built: syntax errors, citations, word limits, figures, unsupported statements.

### 3.2 Moving work out of the model: sources, code, tools

**Retrieval is the strongest compensation for missing knowledge, but not a complete one.**
- For: with a literature store, Llama 3.1 8B rose from 61.5 to 75.2 on PubMedQA. An 8B model trained for the task beat GPT-4o by 5% in correctness. GPT-4o without retrieval invented 78–90% of its citations ([2411.14199](https://arxiv.org/abs/2411.14199)).
- For: across Qwen3 models from 0.6B to 14B, searching a larger collection could often match using the next larger model. The gain came from finding the right passage more often, not from using it better ([2510.02657](https://arxiv.org/abs/2510.02657)).
- Against: given a passage that contains the answer, Qwen2.5 7B still got only 14.6% of the questions right that it couldn't answer alone. Adding passages also broke many answers it already knew ([2603.11513](https://arxiv.org/abs/2603.11513)). This is one author, older models, 1,000 short questions and exact-match scoring.
- Against: in biomedical questions with 7B to 72B models, retrieval gained 1–2 points, and the choice of model mattered much more ([2606.04127](https://arxiv.org/abs/2606.04127), abstract).
- **More passages are not better for small models.** The untrained 8B improved from 5 to 10 passages and got worse beyond that ([2411.14199](https://arxiv.org/abs/2411.14199)).

The local check from yesterday points the same way: on one paper the 27B answered 12 of 12 questions and the 8B 8 of 12, whichever way the document was read ([2.10](local-intelligence-research.md#210-better-reading-of-long-documents)). **So use the larger model whenever sources must be combined. Retrieval does not make the 8B good at it.**

**Small models also search too rarely.** They call search less often than large ones, although they know less ([2604.04651](https://arxiv.org/abs/2604.04651), abstract). The app's choice to search first and let code fix the number of rounds is right. In plain chat nothing triggers a search at all (3.5).

### 3.3 Replacing the model where the task is really a classification

**Sorting email depends on this user's habits, not on intelligence.** One researcher compared eleven systems on 231 of his own emails, with labels he confirmed by hand ([2610.32955](https://arxiv.org/abs/2610.32955)):

| System | Message type | Urgency | Needs a reply | Is noise | Time per email |
|---|---|---|---|---|---|
| Word counts plus logistic regression, trained on about 200 labels | **0.79** | **0.74** | **0.83** | **0.90** | under 1 ms |
| Gemma 4 26B-A4B (hosted) | 0.74 | 0.63 | 0.80 | 0.81 | 0.76 s |
| Qwen2.5 7B (hosted) | 0.57 | 0.44 | – | – | 0.48 s |
| Always guessing the commonest answer | 0.57 | 0.70 | 0.74 | 0.52 | – |

- These are accuracies from one split of the data; over five splits the classifier averaged 0.77 on type. Its lead over the best hosted model was **not statistically significant** on any field.
- It never predicted the two rarest types, offers and spam.
- Three labelled examples per class in the prompt did not help Gemma 4.
- **The classifier ignored 18% of the emails that needed action, against 4% for Gemma 4.** Choosing the cut-off with the cost of a missed email in mind brought that to 10%.
- The sender's relationship to the owner was right 98.6% of the time when copied from another email of the same contact (63% of emails had one), against 60% when a model read it from the text.

A pre-registered follow-up trained small decision models on up to 587 labels. The 4B model cleared the three-point margin set in advance on message type only with all labels (+3.3). Both models lost on the three action switches. The author advises giving new labels to the classifier and the contact list first ([2611.21393](https://arxiv.org/abs/2611.21393)).

**Limits:** one inbox, one person, emails in Italian and English, and labels made while looking at model suggestions. Both papers are by the same author. The direction is plausible and the cost is tiny, but the size of the effect on another inbox is unknown.

### 3.4 Combining models

- **Debate and mixtures hurt small models.** With Llama 3.1 8B, Mixtral and Gemma 2 27B, three discussion methods failed to beat the best single member and lost up to 5.5%, mostly through groupthink ([2510.05077](https://arxiv.org/abs/2510.05077)).
- **Combining without discussion can help on maths and science questions with one right answer.** The same paper reports up to 4.8 to 6.7% over the better of two small models, depending on the test.
- **The gain is capped by how often all models fail together.** Across 67 models, combining "rarely beats the single best model" without a strong signal for which model to ask ([2606.27288](https://arxiv.org/abs/2606.27288)) [large]. More accurate models also make more similar mistakes ([2506.07962](https://arxiv.org/abs/2506.07962), abstract).
- On this machine a second chat model means a swap of 4–9 s (design-research G2).

**A planner that thinks, with workers that don't, is supported.** With Qwen3 models, thinking in the coordinator gave the largest gains and thinking in the workers gave little or did harm. An 8B team matched a 32B model with tools on one agent benchmark, at 23.0 each ([2601.11327](https://arxiv.org/abs/2601.11327)). This is how the app is set up today ([`delegation.ts:463`](../../packages/server/src/delegation.ts), `:931`).

### 3.5 Knowing when the model is probably wrong

- **Asking a model how sure it is doesn't work well enough.** All models tested were overconfident ([2512.24661](https://arxiv.org/abs/2512.24661), abstract), and small ones more so (2.3).
- **Token probabilities carry some signal.** On Qwen3-0.6B the uncertainty of the answer token separated right from wrong answers with an AUROC of 0.68, where 0.5 is chance. Comparing two quantised copies added nothing useful ([2611.16478](https://arxiv.org/abs/2611.16478), abstract). The models were far smaller than the ones used here.
- **Checking against a source works better**, because the question changes from "is this true?" to "does this passage say so?". That is the claim check, already built ([ADR-0022](../adr/0022-claims-checked-against-their-passage.md)).

**The unprotected case is a question with no source.** In plain chat with no folder and no document:
- the system prompt says nothing about not knowing ([`chat.ts:71`](../../packages/server/src/chat.ts))
- no check looks at the facts, because those checks need a source
- chat has no web search; that exists only in tasks and reports ([ADR-0014](../adr/0014-per-task-web-research-with-approved-calls.md))
- the reply looks the same as a grounded one

This is the widest gap in section 2 and the only one the app says nothing about. The absence of a source is a fact the app knows for certain, so it needs no estimate of confidence.

### 3.6 The user's part

- **Sources help people catch errors; explanations don't.** In a pre-registered experiment with 308 people, clickable sources reduced reliance on wrong answers. Explanations raised agreement with right and wrong answers alike ([2502.08554](https://arxiv.org/abs/2502.08554)) [large].
- **Citations also raise trust when they are wrong.** Showing confidence lowered trust whether it was high or low ([2504.06435](https://arxiv.org/abs/2504.06435), abstract) [large]. So a citation that was not checked is worse than none, and a percentage on every answer would not help.
- **Marking single words as uncertain backfired**: people agreed with the model more. Marking reasoning steps made them check outside sources less ([2605.28571](https://arxiv.org/abs/2605.28571), abstract, 192 people) [large].
- **Clarifying questions have a hidden cost.** People who had answered questions first accepted 52% of faulty answers, against 39% without ([2611.01087](https://arxiv.org/abs/2611.01087), 180 people) [large].
- **Restating helps.** When a task arrived in pieces over several turns, results fell by 39% on average across 15 models. The same pieces given in one message reached 95% of the full result ([2505.06120](https://arxiv.org/abs/2505.06120)). Repeating earlier instructions inside the conversation recovered only part of it, and that was tested on two GPT-4o models [large].

The approval step, the side-by-side draft and the opened passage behind a claim fit this evidence. They should stay.

### 3.7 Fine-tuning

**Possible now, still not worth building in.**
- Training no longer needs a Python setup by hand. Unsloth Desktop, a beta, installs on Windows with an `.exe` and offers training without code ([docs](https://unsloth.ai/docs/get-started/install/windows-installation)) [vendor]. Its stated minimum for 4-bit training is 6.5 GB for a 9B model and 22 GB for a 27B ([requirements](https://unsloth.ai/docs/get-started/beginner-start-here/unsloth-requirements)) [vendor]. llama.cpp's own trainer is still "very much WIP" ([README](https://github.com/ggml-org/llama.cpp/blob/master/examples/training/README.md)).
- It doesn't add knowledge. New facts are learned slowly, and once learned they increase hallucination ([2405.05904](https://arxiv.org/abs/2405.05904), abstract). Imitating a stronger model copies its style, not its accuracy ([2305.15717](https://arxiv.org/abs/2305.15717), abstract).
- It works for narrow formats. An 8B model trained on 219 examples reached 83% accuracy on a fixed 18-field form ([2606.05781](https://arxiv.org/abs/2606.05781), abstract) [vendor]. None of the app's five uses looks like that.
- For email sorting, the closest test to this app, it lost to a simple classifier on most fields (3.3).

### 3.8 A hosted model for the hard part

**It would help most where the app needs it least, and it conflicts with a stated goal.** The README lists cloud model APIs as a non-goal.

- **Document work gains little**, going by section 2.1. Recall and long agent work gain a lot. Recall is better served by an approved web search, which also returns a source.
- **Automatic redaction is not safe or useful enough.** With Llama 3.1 8B on the local side, letting a small model rewrite the request for GPT-4o gave *worse* average results than not asking GPT-4o at all (70.7 against 74.0). A specially trained rewriter reached 80.5, and 4–8% of its requests still leaked something unnecessary ([2606.04067](https://arxiv.org/abs/2606.04067), Table 3).
- **Hiding names doesn't hide the purpose.** With sensitive values removed, a hosted model still guessed the purpose of the request 93–99% of the time ([2609.32642](https://arxiv.org/abs/2609.32642), abstract). Anonymising text did not stop models from inferring personal attributes ([2310.07298](https://arxiv.org/abs/2310.07298), abstract).
- **Providers keep data for a while.** OpenAI keeps API content in abuse logs for up to 30 days by default ([docs](https://platform.openai.com/docs/guides/your-data)). Anthropic deletes API content within 30 days, with exceptions ([privacy center](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data)). Google uses content from the free Gemini API to improve products and lets people read it, except for users in the EEA, Switzerland and the UK ([terms](https://ai.google.dev/gemini-api/terms)). Ollama says it keeps no cloud prompts ([FAQ](https://docs.ollama.com/cloud/faq)) [vendor].

If the goal ever changes, the pattern to copy is the approved web search: one message at a time, the exact text shown, never from a sensitive folder, never automatic.

### 3.9 Cost summary

| Compensation | Extra time | Extra VRAM | Where it works | Where it fails |
|---|---|---|---|---|
| Give the source | Reading the text once, then cached | None, or 0.6–1.3 GB for an embedder | Documents, research | Combining passages with an 8B |
| Check by code and repair once | One call when a check fails | None | Figures, pages, limits, syntax | Meaning |
| Check claims against passages | About 1 s (8B) to 4 s (27B) each ([ADR-0022](../adr/0022-claims-checked-against-their-passage.md)) | None | Summaries, citations | No source, joined facts |
| Thinking | Up to 2,048 or 6,144 tokens | None | Combining given facts, strict instructions | Plain summaries; mixed for recall |
| Voting over N answers | N times | None | Answers that can be checked | Facts, free text |
| Larger model for failed steps | One swap, 4–9 s | None | Steps with a check | Steps without one |
| Classifier on own labels | Under 1 ms | None | Sorting email | Rare classes, new senders |
| Hosted model | Network time | None | Recall, long tasks | Privacy |

---

## 4. What can't be compensated for

The app should say these plainly, or not offer them.

| Limit | Why | What the app should do |
|---|---|---|
| **Facts from memory**: names, dates, figures, who wrote what | 17–21% recall against 65–79% for Claude Fable 5.2 and GPT-6.3 Astra ([page](https://artificialanalysis.ai/models/gpt-6-3-astra)). Neither thinking nor voting adds knowledge (3.1) | Mark the answer (5.3). Never invent references; built for academic mode |
| **Long unattended work** | 5.6% on Terminal-Bench 4.1 for the current flagship, 0.0% on the assistant test | Don't offer a "handle my inbox" mode. Keep short steps and approvals. Scheduled tasks already stop at the gate |
| **Judging its own work** | Small models pick the right attempt much less often (2.3) | Don't show a self-rating. Show which checks passed |
| **Expert judgement in a special field** | 15% against 80% on HLE-Diamond | Nothing to build. The report says what the sources say, not what is correct |
| **Resisting hidden instructions** | The best attack worked 45% of the time on Qwen3-4B and 4.7% on GPT-5, on the same tasks ([2606.10525](https://arxiv.org/abs/2606.10525)). Larger local models were not tested with that attack | Keep the gates in code. Never relax them because a model seems reliable |
| **Knowing what is missing from a summary** | No test found measures it at this size | Say "covers pages 1–15", not "complete". The receipt already reports parts read |

---

## 5. Recommendations

### 5.0 What the app already does for each gap

| Gap | Built | Left |
|---|---|---|
| Missing knowledge | Folder search, reports with approved web search, documents kept in the conversation | Plain chat says nothing (5.3) |
| Combining sources | Whole documents for models above 10B, passages in order, offer of the larger model | Thinking stays off (5.2) |
| Not recognising errors | Checks on code, citations, figures, limits and claims; one repair each | Nothing more without a source |
| Reliability over steps | Plan, short steps, checks, escalation in one batch, stuck detection | Nothing worth adding |
| Arithmetic and data | Sandboxed JavaScript and SQL | Nothing worth adding |
| Personal judgement | Examples from edited drafts, blind choices | Triage does not learn (5.4) |
| Overtrust | Approvals, receipts, "supported" instead of "verified" | Answers from memory look like checked ones (5.3) |
| Staying local | Approval for everything that sends data out | Ollama cloud models (5.1) |

### 5.1 Treat Ollama cloud models as hosted

**Current state.** Ollama can run models on its own servers through the same local address. They "behave like regular models": they are listed, pulled and called in the same way ([Ollama blog](https://ollama.com/blog/cloud-models)), after signing in ([docs](https://docs.ollama.com/cloud/models)). The model list marks them with `remote_model` and `remote_host` ([docs](https://docs.ollama.com/api/tags)). The app doesn't read either field ([`ollama.ts:29-43`](../../packages/providers/src/ollama.ts)), so such a model looks local. From the code:
- **Page images may be sent without anyone choosing it.** Without a dedicated OCR model, scanned pages go to the *smallest* model with vision ([`ocr.ts:44-55`](../../packages/server/src/ocr.ts)). A cloud model has no weights on disk; Ollama reports the size of its small stub ([`model_list.go`](https://github.com/ollama/ollama/blob/main/server/model_list.go)), so it would sort first if Ollama reports vision for it.
- `pickFastModel` also takes the smallest model ([`models.ts:63-68`](../../packages/core/src/models.ts)). Today that only adds a "(fast)" label in the command menu.
- Nothing stops a cloud model from being used in a sensitive folder or with Gmail. [ADR-0009](../adr/0009-gmail-connector-read-label-draft.md) and the README both state that this text stays on the machine.

This needs a user who has signed in to Ollama and pulled a cloud model. **It follows from the code of both projects and was not tested.**

**Proposal.**
1. Read both fields in `TagsRes`, and treat a name ending in `cloud` as remote too. Store `remote: true` on `ModelInfo`.
2. Leave remote models out of every automatic choice: main, fast, OCR, embedder, judge, helper calls.
3. Refuse them on the server for sensitive folders, Gmail and saved documents. Elsewhere, label them "Runs on Ollama's servers".
4. Set `OLLAMA_NO_CLOUD=1` when the app starts Ollama ([FAQ](https://docs.ollama.com/faq)), with a setting to allow it.

**How to measure.** Tests on the fake Ollama server: a list with a stub that has `remote_host` and vision must never be picked for OCR, and a sensitive folder must refuse it before any request is sent.

### 5.2 Thinking for document and multi-source questions

**Current state.** Auto looks only at the wording of the message ([`cognition.ts:31-44`](../../packages/core/src/cognition.ts), [`chat.ts:304`](../../packages/server/src/chat.ts)). An attached paper makes no difference. "Compare the limits of both studies" gets no thinking, and a message starting with "summarize" or "what is" is treated as trivial. Reports always run with thinking off ([`research.ts:211`](../../packages/server/src/research.ts)).

**Proposal.** An experiment first, then a change only if it wins:
1. Pass "a document or retrieved passages are present" to `classifyCognitiveEffort`. Use Balanced for questions that compare, combine or ask why.
2. Leave plain summaries, lookups and questions without a source at Instant. For those the evidence is mixed or points the other way.
3. Try thinking for the report's gap check and final writing. Leave delegated workers as they are (3.4).
4. Read the model's thinking levels from `/api/show` instead of assuming them. Deep sends `high` ([`cognition.ts:138`](../../packages/core/src/cognition.ts)), but the card of Qwen3.8-27B lists only `low`, `medium` and `xhigh` ([card](https://huggingface.co/Qwen/Qwen3.8-27B)). Ollama says it replaces a name it doesn't support with the model's default ([docs](https://docs.ollama.com/capabilities/thinking)).

**How to measure.** Add a `thinking` switch (5.5) and compare versions with fact lists: ten documents, questions split into "stated in one place" and "needs two or more places". Ship only for the second group, and only if the interval is above zero. Record the added seconds next to the score.

**Risk.** Longer waits for no gain. Published results used no tight limit; the app stops at 2,048 tokens.

### 5.3 Say when an answer rests on memory alone

**Proposal.**
1. When a reply used no document, passage, email or tool, put one line under it: "From the model's memory. Nothing was looked up." Decide it in code from the receipt.
2. Show it only when it matters: the reply contains names, dates, figures or titles that aren't in the user's own messages. `writing-checks.ts` already finds figures this way. Leave it off for rewriting, translation, code and small talk.
3. Offer **Look this up**, which opens Research with the question filled in. The user approves the search as today.
4. Add one sentence to the system prompt: say so when unsure of a fact. Expect little from it alone.

**No percentage.** Confidence figures lower trust in right and wrong answers alike (3.6).

**How to measure.** Twenty factual questions with known answers and ten rewriting requests as pinned cases. By code: the line appears on the first group and not on the second. For item 4, count wrong answers, and answers that admit not knowing, before and after. For use, count how often Look this up is clicked; store the count only.

**Risk.** A line on every message gets ignored. Keep rule 2 strict.

### 5.4 Triage that learns from the user's own labels

**Current state.** Sorting is done by the model reading each email. When the user changes the proposed labels at the approval step, the correction is used once and forgotten, unless they type a rule. Lessons cover drafts only ([`delegation.ts:775`](../../packages/server/src/delegation.ts)).

**Proposal.**
1. Store one row per approved label change: sender address, the words of subject and snippet as counts, the model's proposal, the user's choice. Never from sensitive folders. List and delete them next to the lessons.
2. **Contact memory first.** When earlier emails from the same address always got the same label, show that to the model and the user. It needs no training.
3. From about 200 labels, train a logistic regression on word counts in plain TypeScript. No new dependency and no GPU.
4. **Use it as a second opinion, never as a filter.** Show "you usually label these X" and mark disagreements for the user to look at. Never hide an email on its verdict: the study's classifier missed 18% of the emails that needed action.

**How to measure.** Train on the older 80% and test on the newer 20% of the user's own labels, keeping threads together. Report the model alone, the contact rule, the classifier, and emails needing action that were marked as noise. Build step 3 only if it beats the contact rule. An inbox of 135 test emails gives an interval about 15 points wide ([2611.21393](https://arxiv.org/abs/2611.21393)), so expect "can't tell" at first.

**Risks.** Word counts from emails are still private data. Keep them local and delete them with the account. Labels agreed to without reading teach the model's own mistakes back, so count only changed labels and explicit confirmations.

### 5.5 Benches that can measure compensation

**Current state.**
- **The Local Intelligence Lab can't show what the pipeline is worth.** Its two sides get different inputs. The plain side of the search test receives the text with the headings that name each error code removed ([`bench.ts:521`](../../packages/server/src/bench.ts)). The plain side of the thinking test is told to think "in exhaustive detail" and then fails for using more than 280 tokens ([`bench.ts:280-287`](../../packages/server/src/bench.ts)). Six cases are too few in any case.
- The version comparison has switches for guidance, claim check, rewriting and whole documents ([`chat.ts:105`](../../packages/server/src/chat.ts)), but none for thinking.
- Nothing measures guessing. The golden checks have no "should say it doesn't know" ([`golden.ts:11`](../../packages/core/src/golden.ts)).

**Proposal.**
1. Add `thinking` to `ChatSwitches`.
2. Give both Lab sides the same material and prompt. The plain side is the model alone; the other side is the app. Score only the answer, and show tokens and time beside it.
3. Add a check for questions that can't be answered from the material, scored by code: right, wrong or declined.
4. Report wrong answers separately from declined ones everywhere. One pass rate hides the difference in 2.2.

**How to measure.** Run a version against itself: the result must be "can't tell". Then run the plain model against the app on the fact lists.

### 5.6 The model catalogue

**Muse Glimmer 1.5** (30B, Apache-2.0, 2026-12-18) is offered at 19 GB for 24 GB cards ([Ollama](https://ollama.com/library/muse-glimmer-1.5)), with 4-bit versions made by the vendor using quantisation-aware training ([card](https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B)) [vendor]. On the tests both models took, it beats Qwen3.8-27B on terminal work (34.8% against 5.6%) and HLE-Diamond (24.7% against 15.3%), is level on medical records (23.3% against 22.8%) and hallucinates slightly more when it doesn't know (34% against 29%) ([page](https://artificialanalysis.ai/models/muse-glimmer-1-5)). It is presented as a model for coding and agents. Nothing found covers summaries or prose. **Measure it before recommending it.**

**Gemma 4.** The catalogue recommends the 12B as "STEM & Math Specialist" and the 26B as the fast model ([`catalog.ts:42-52`](../../packages/core/src/catalog.ts), `:92`). Both guess when they don't know (2.2), although the 26B summarises faithfully (2.1). Add to the caution text: "Often guesses instead of saying it doesn't know. Give it the source."

**How to measure.** Writing Bench and fact lists for both models, then blind choices. Check memory at 32K context: 19 GB leaves little room on 24 GB.

### 5.7 Start again with everything stated

**Proposal.** After several corrections to the same text, offer "Start again with everything stated". The loaded model merges the user's messages into one request, the user edits it, and it runs in a new conversation with the same document. This extends the follow-up rewriting in `query-rewrite.ts`, which today only serves search.

**How to measure.** Ten writing tasks, each split into four messages, compared with the merged request: stated limits met, checked by code, and a blind choice.

**Risk.** The evidence is from code, database, maths and similar tasks, not letters. Translation showed no loss. If the test shows no gain, drop it.

---

## 6. Considered and rejected

| Idea | Why not |
|---|---|
| Voting or best-of-N for chat, email, summaries or facts | No gain in truthfulness at 25 times the cost, almost none on free text, and harm on very small models (3.1) |
| Debate, role-play teams, mixture of agents | Small models reinforce each other's mistakes (3.4). Confirms the earlier rejection |
| A second model as a routine check on every answer | Errors are correlated (3.4), and each check costs a swap. The 8B already caught 37 of 40 false claims against the 27B's 40 ([ADR-0022](../adr/0022-claims-checked-against-their-passage.md)) |
| A hosted helper behind automatic redaction | Worse than staying local with a prompted rewriter, and the purpose still leaks (3.8) |
| A confidence score on answers | Poorly calibrated (3.5) and misread by people (3.6) |
| Highlighting uncertain words | Increased agreement with the model (3.6) |
| Clarifying questions by default | People check less afterwards (3.6). Models also rarely ask by themselves, and least when they have retrieved text ([2605.25284](https://arxiv.org/abs/2605.25284), abstract) [large]. The editable plan does the same job with the user looking at it |
| Thinking for delegated workers | Little or negative effect (3.4) |
| Fine-tuning a personal model | No evidence of a gain for these uses (3.7). Export and adapter loading stay as they are |
| A language model trained for inbox triage | Lost to word counts on three of five fields (3.3) |
| More passages for the 8B | Got worse beyond ten (3.2) |
| A free assistant over the mailbox | 0.0% on the closest benchmark (2.1) |

---

## 7. Corrections and open questions

### 7.1 What changes in the earlier notes

| Earlier statement | Now |
|---|---|
| "Nothing found clearly beats" Qwen3.8-27B at this size ([local-intelligence 2.9](local-intelligence-research.md#29-refresh-the-model-catalogue)) | **Out of date after a day.** Muse Glimmer 1.5 does, on agent work and expert questions. Open for this app's uses (5.6) |
| No source settles thinking for reports and workers ([local-intelligence 5](local-intelligence-research.md#5-open-questions-that-need-a-local-measurement), question 4) | **Partly settled.** Workers: leave it off. Planner: leave it on. Reports: evidence favours trying it, not enough to switch (3.1, 3.4) |
| Training in the app is out because standard tools need Python ([flagship 4.3 and 7](flagship-research.md#7-rejected-ideas-and-why)) | **The reason is out of date, the conclusion stands.** A no-code Windows trainer exists (3.7). The better reason is that nothing shows a gain |
| Vote over three samples for short answers ([flagship 3.1](flagship-research.md#31-what-measurably-helps-or-hurts-at-132b), repeated in local-intelligence 4) | **Narrower.** Only for calculations, where the sandbox is the better tool. Never for facts. It was not built; leave it so |
| Gemma 4 26B-A4B as the fast replacement, weak mainly at long context (local-intelligence 2.9) | **Incomplete.** It also answers wrongly about 70% of the time on facts it is asked to recall (2.2) |
| Email text reaches "only the local model" ([ADR-0009](../adr/0009-gmail-connector-read-label-draft.md)) | **True only while no Ollama cloud model is selected** (5.1) |

### 7.2 Open questions that need a local measurement

1. **Does a cloud stub really win the OCR choice?** Test it with the fake server, not with a real page.
2. **Does thinking limited to 2,048 tokens help on documents with 4-bit weights?** Every published figure here is for hosted models, mostly without a tight limit.
3. **What does Ollama do with `high` for Qwen3.8-27B?** `/api/show` lists the levels.
4. **How much do 4-bit weights change guessing?** The figures in 2.2 are not for the installed files.
5. **Does Muse Glimmer 1.5 fit with 32K of context and the 3D view open,** and how well does it summarise?
6. **What do local summaries leave out?** Fact lists from the user's own papers, 27B against 8B.
7. **How often does the user change proposed labels?** This decides whether 5.4 ever gets enough examples.
8. **Do people use Look this up,** or learn to ignore the line?

---

## 7a. What was built, and what measuring it showed (2026-12-19)

| Recommendation | Result |
|---|---|
| 5.1 Cloud models | Built as proposed, with the check in the provider so that it fails closed ([ADR-0026](../adr/0026-models-that-run-elsewhere.md)) |
| 5.2 Thinking about documents | Built, for questions ([ADR-0029](../adr/0029-thinking-about-documents.md)). An 8B went from 35% to 85% on questions that combine passages; for the 27B the gain could be chance. Not tried for reports |
| 5.3 Answers from memory | Built ([ADR-0027](../adr/0027-answers-from-memory-are-marked.md)). The extra sentence in the system prompt had no effect and was left out |
| 5.4 Sorting email | Built ([ADR-0028](../adr/0028-sorting-email-from-the-users-own-decisions.md)). The word model tests itself on the user's decisions and stays off until it clearly beats going by the sender |
| 5.5 Benches | Built. Both sides of the Lab get the same material, and guesses are counted apart from "doesn't know" |
| 5.6 Catalogue | Gemma 4 warning added. **Muse Glimmer 1.5 was not measured:** it needs Ollama 0.40.25, which is only a release candidate so far |
| 5.7 Start again | **Dropped, as proposed for this outcome.** Ten writing tasks, each given in four messages and as one restated request, graded by code: 8B 92% against 96% (-7 to +18 points, three runs), 27B 94% against 99% (0 to +13, two runs). Neither is clear. What went missing was mostly a length or format limit from an earlier message, which the app's own check reads only from the latest one |

Answers to the questions in 7.2:

- **1.** A cloud stub did win the choice for reading pages whenever it reported vision. Now it is never considered.
- **2.** Yes for an 8B at 4 bits, see above. Unproven for the 27B.
- **3.** Ollama lists `low`, `medium` and `xhigh` for Qwen3.8-27B, with `medium` as the default. Deep had been running at `medium`.
- **4.** Not measured directly. On 36 easier questions the installed 4-bit files never said that they didn't know.

---

## 8. Sources

**Benchmarks, first-party pages (read 2026-12-19)**
- Artificial Analysis: [methodology](https://artificialanalysis.ai/methodology/intelligence-benchmarking) · [AA-Omniscience](https://artificialanalysis.ai/evaluations/omniscience) · [AA-CalendarBench](https://artificialanalysis.ai/evaluations/aa-calendarbench)
- Artificial Analysis, models: [Qwen3.8-27B](https://artificialanalysis.ai/models/qwen3-8-27b) · [Muse Glimmer 1.5](https://artificialanalysis.ai/models/muse-glimmer-1-5) · [Qwen4-35B-A3B](https://artificialanalysis.ai/models/qwen4-35b-a3b) · [Gemma 4 26B-A4B](https://artificialanalysis.ai/models/gemma-4-26b-a4b) · [Gemma 4 12B](https://artificialanalysis.ai/models/gemma-4-12b) · [Qwen3.5-9B](https://artificialanalysis.ai/models/qwen3-5-9b) · [Claude Fable 5.2](https://artificialanalysis.ai/models/claude-fable-5-2) · [GPT-6.3 Astra](https://artificialanalysis.ai/models/gpt-6-3-astra)
- Vectara hallucination leaderboard: https://github.com/vectara/hallucination-leaderboard
- Epoch AI: https://epoch.ai/data-insights/consumer-gpu-model-gap

**Model cards and tools**
- Qwen3.8-27B: https://huggingface.co/Qwen/Qwen3.8-27B
- Muse Glimmer 1.5: https://huggingface.co/meta-models/Muse-Glimmer-1.5-30B · https://ollama.com/library/muse-glimmer-1.5
- Unsloth: https://unsloth.ai/docs/get-started/install/windows-installation · https://unsloth.ai/docs/get-started/beginner-start-here/unsloth-requirements
- llama.cpp training: https://github.com/ggml-org/llama.cpp/blob/master/examples/training/README.md

**Hosted services and Ollama**
- Ollama: [cloud models](https://docs.ollama.com/cloud/models) · [cloud FAQ](https://docs.ollama.com/cloud/faq) · [local FAQ](https://docs.ollama.com/faq) · [model list API](https://docs.ollama.com/api/tags) · [thinking](https://docs.ollama.com/capabilities/thinking) · [blog](https://ollama.com/blog/cloud-models) · [`model_list.go`](https://github.com/ollama/ollama/blob/main/server/model_list.go)
- Data handling: [OpenAI](https://platform.openai.com/docs/guides/your-data) · [Anthropic](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data) · [Gemini API](https://ai.google.dev/gemini-api/terms)

**Papers read in the body for the figures cited**
- The gap: 2509.06861 · 2511.13029 · 2610.39006
- Compute and combining: 2510.05077 · 2601.11327 · 2603.06612 · 2605.07686 · 2606.27288
- Sources and email: 2411.14199 · 2510.02657 · 2603.11513 · 2610.32955 · 2611.21393
- People, conversation and security: 2502.08554 · 2505.06120 · 2606.10525 · 2611.01087
- Privacy: 2606.04067

**Papers read as abstracts**
- 2305.15717 · 2310.07298 · 2405.05904 · 2409.11055 · 2504.06435 · 2506.07962 · 2512.03503 · 2512.24661 · 2604.04651 · 2605.25284 · 2605.28571 · 2606.04127 · 2606.05781 · 2609.32642 · 2611.02208 · 2611.11201 · 2611.16478

All arXiv numbers resolve at `https://arxiv.org/abs/<id>`.
