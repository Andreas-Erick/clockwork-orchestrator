# Clockwork Orchestrator: adding skills, and what to take from a teaching skill

Date: 2026-12-23. This builds on [`local-intelligence-research.md`](local-intelligence-research.md) (reading speed, prompt cache, benches), [`capability-gap-research.md`](capability-gap-research.md) and [`engagement-research.md`](engagement-research.md) (background work).

Two questions:

1. **How can this app use skills: reusable instruction packages in the `SKILL.md` style that a user installs or writes?**
2. **How can the app take over what the [`teach` skill](https://github.com/mattpocock/skills/tree/main/skills/productivity/teach) does well?**

Ground rules:
- Code references are to `main` at `0187962`. Each was checked in the code. Nothing was run on the machine for this report: no app, no tests, no model.
- Text in fetched pages and skill files was treated as material to study, not as instructions.
- **[large]** marks a result obtained mainly with large hosted models that may not carry over to 8–27B ones. **[abstract]** marks a paper read only as an abstract. **[LOCAL]** marks a figure measured earlier on this project's PC. **Unverified** marks a claim that could not be confirmed at its source.
- Facts carry a link or a file reference. Sentences marked **Inference** are conclusions drawn from them. **Proposal** sections are recommendations.
- Token counts use the app's own estimate of 3.5 characters per token ([`chat.ts:67`](../../packages/server/src/chat.ts)). They are not tokenizer counts.

---

## 1. Executive summary

**Question 1: add skills as plain text the user picks.** Import a folder or write one in the app, keep the text in the app's database, and let the user choose one skill under Options. The app puts the text into the prompt. The model never picks a skill, reads its files or runs its scripts. This fits small models and adds little risk.

**Question 2: build the valuable parts of `teach` as app code.** Loading `teach` unmodified would not work. It expects a coding agent that can read and write files, search the web, open a browser and come back to its own notes. Chat here has none of those. Its best ideas are recall practice, spacing, a goal, a record of what was learned and lessons tied to sources. Most of these are state, timing and checks, which code does better than a prompt.

| # | Recommendation | Expected gain | Evidence | Effort | Cost while in use |
|---|---|---|---|---|---|
| 1 | **Skills in chat**: import or write, pick one, see it on the receipt | Medium where a skill holds steps the model lacks; none or negative elsewhere | Medium: independent, but no 8B model and few task types | M | Up to about 2,500 tokens of prompt |
| 2 | **With and without the skill**, in the existing version comparison | Indirect: shows whether a skill helps | Strong (code) | S | Bench time |
| 3 | **Quiz me on this document**, with review dates kept by the app | High for remembering | Strong for recall and spacing in people; not tested in this app | M | One or two model calls per quiz |
| 4 | **Skills in tasks**: the same text for the planner and each step | Unknown | Weak for small models | S–M | The same text again in every step |
| 5 | **A course**: goal, sources, lessons, records | Medium | Medium: the parts are supported, the whole is not | M | A report-sized run per lesson |
| 6 | **Offer a skill by fixed rules** in the one-line suggestion | Small | Weak | S | None |

Effort: S = days, M = 1–2 weeks. These sizes are estimates.

**Do 1 and 2 together first.** A skill feature without a way to test skills invites long prompts that make answers worse. Then do 3. It is useful alone and needs neither skills nor courses.

---

## 2. What the evidence says about skills

### 2.1 The format

The [Agent Skills specification](https://agentskills.io/specification) defines a folder with a `SKILL.md` file: YAML frontmatter, then Markdown.

- `name` is required: 1–64 characters, lowercase letters, digits and hyphens, and it must match the folder name.
- `description` is required: 1–1,024 characters.
- `license`, `compatibility`, `metadata` and the experimental `allowed-tools` are optional.
- `scripts/`, `references/` and `assets/` are optional folders.
- Loading has three stages: name and description (about 100 tokens), then the body (under 5,000 tokens and 500 lines recommended), then linked files when needed.

The [guide for client authors](https://agentskills.io/client-implementation/adding-skills-support) advises lenient loading: warn about a bad name, but skip a skill without a description. It also advises loading skills from a project folder only when the user trusts that folder.

### 2.2 How apps with local models do it

All three were read in source.

| | Ollama's experimental agent | Open WebUI | goose |
|---|---|---|---|
| Storage | Folders, user and project level | Database | Folders, user and project level |
| User picks | Yes | Yes, by mention | Yes, as a slash command |
| Model picks | Yes, through a tool, **after the user approves** | Yes, through a tool | Yes, through a tool |
| Linked files | Listed, not read automatically | Read through tools; not available when skill tools are off | Read one at a time, only from the known list |

Three details matter here:

- Ollama's code says that loading a skill grants no permissions. It asks before a model-chosen load because the instructions can steer the run. The feature was not in release v0.40.25, so the app can't rely on it.
- Open WebUI has a path for models without skill tools: it adds the picked skill's text to the system message. That is close to the design proposed here.
- In what I read, none of the three offers evidence that small models pick skills well.

### 2.3 Can small models choose and follow skills?

**Choosing.** One study tested this on local-size models ([2602.16653](https://arxiv.org/abs/2602.16653)). With 5–6 candidates, a 12B and a 30B model picked the right skill in 99–100% of cases. A 4B model fell to 78% on one of three datasets. A 270M model mostly failed. The models were unquantised. No 8B model was tested, and I saw no test of "no skill applies here", which is the usual case in chat.

**Following.** In the same study, loading the right skill helped in most cases but not all:

| Task | 4B | 12B | 30B |
|---|---|---|---|
| Financial tagging: without → with skill | 0.216 → 0.219 | 0.433 → 0.503 | 0.184 → 0.564 |
| Insurance classification: without → with skill | 0.500 → 0.525 | 0.500 → 0.575 | 0.500 → **0.450** |

Putting every skill in the prompt at once often hurt. On the tagging task the 12B model dropped to 0.314 and the 30B model to 0.082. These are classification tasks, not writing or chat.

**Length and number.** SkillsBench ([2602.12670](https://arxiv.org/abs/2602.12670), v4) ran 87 tasks with 18 model and tool combinations **[large]**. Curated skills raised the pass rate from 33.9% to 50.5%. Compact and standard-length skills gained 19.0 and 21.5 points. Comprehensive ones gained 0.7, but only five tasks were in that group. Four or more skills gained less than one to three. Some tasks got worse, for example when a skill pushed a heavy method where a simple one worked.

**Many rules at once.** Models follow fewer rules as the count grows ([2507.11538](https://arxiv.org/abs/2507.11538)) **[large]**. One open model followed 100% of 10 rules, 54% of 50 and 27% of 100. Most failures were rules left out. I found no figures for 8–27B models.

**Inference:** one short skill, picked by the user, is the safe choice. Model picking looks possible from about 12B, but the case that matters most was not tested.

### 2.4 Are third-party skills safe?

Published skills include harmful ones, but how many is disputed:

- One study of 98,380 skills confirmed 157 as malicious ([2602.06547](https://arxiv.org/abs/2602.06547)).
- Another found at least one weakness in 26.1% of 31,132 skills. Skills with scripts were 2.12 times more likely to have one ([2601.10338](https://arxiv.org/abs/2601.10338)) **[abstract]**.
- A third found that scanners flag up to 46.8% of skills, but only 0.52% stayed suspicious once the whole repository was considered. It also describes abandoned repositories being taken over ([2603.16572](https://arxiv.org/abs/2603.16572)) **[abstract]**.

**Inference:** a scan can't settle whether a skill is safe. Limiting what a skill can do is more reliable than judging its text.

---

## 3. Part 1: skills in this app

### 3.1 Current state

There is no skill support. The parts that matter:

- **Prompt.** Chat builds a fixed system part ([`chat.ts:355`](../../packages/server/src/chat.ts)) and a list of extra instructions for the turn, `turnParts` ([`chat.ts:436-448`](../../packages/server/src/chat.ts)). Academic mode and writing guidance already use that list. A skill fits there.
- **Space.** The recent-history window is at most 6,144 tokens ([`rag.ts:66`](../../packages/server/src/rag.ts)), and system text is subtracted from it ([`rag.ts:797-844`](../../packages/server/src/rag.ts)). Without a change, a 5,000-token skill would leave about 1,000 tokens for the conversation.
- **Tools in chat.** Chat has the two calculation tools and, when connected, read-only Gmail ([`chat.ts:431-435`](../../packages/server/src/chat.ts)). It has no file, web or shell tool and no Approval Gate.
- **Tools in tasks.** Tasks have files, shell, web and Gmail tools ([`tools.ts:550-564`](../../packages/server/src/tools.ts)). Changes, web access and everything in a sensitive folder wait for approval ([`delegation.ts:856-866`](../../packages/server/src/delegation.ts)).
- **Reading a skill as a file doesn't work.** Task steps are told never to follow instructions inside tool results ([`delegation.ts:188-199`](../../packages/server/src/delegation.ts)). That rule is right. The app must insert the skill itself.
- **Scripts.** The sandbox runs only JavaScript and SQL, without files or network ([`pal.ts`](../../packages/server/src/pal.ts)). The task shell has the user's full rights ([`tools.ts:437-447`](../../packages/server/src/tools.ts)).

### 3.2 Proposal: the smallest design

**Where skills live.** In SQLite, as a copy made on import. The next free migration is 22 ([`store.ts`](../../packages/server/src/store.ts) ends at 21). A row holds the name, description, body, linked text files, source, content hash, estimated tokens, and whether it is on.

A copy in the database is simpler than a watched folder. Nothing can change it behind the user's back, there are no paths to guard, and model tools can't reach it, because the app's data folder is closed to them ([`path-guard.ts:15-41`](../../packages/server/src/path-guard.ts)). The cost is that a skill edited outside the app must be imported again.

**Parsing and checks.** A Zod schema in `packages/core`, like every other boundary.

- Refuse a skill without a description, with unreadable frontmatter, or over a size limit.
- Warn, but accept, when the name doesn't match the folder.
- Ignore unknown fields. Other apps add their own.
- Show `allowed-tools`, but never act on it.
- Take only text files. Skip symbolic links and anything outside the folder.

The repo has no YAML parser. A small reader for flat `key: value` lines would cover `name` and `description`, but it fails on multi-line descriptions. The `yaml` package handles those and adds a dependency (decision 4).

**How a skill is chosen.**

| Way | Verdict | Why |
|---|---|---|
| The user picks | **Version 1** | Always right about intent, no tokens spent, works with any model |
| Fixed rules offer one | Later | The composer already does this for reports and edits ([`composer-options.ts:67-82`](../../packages/web/src/lib/composer-options.ts)). It should offer, never switch on |
| The model picks | Leave out | Untested at 8B and for "none applies". It also lets outside text influence which instructions load |

One skill at a time. It stays on for the conversation until the user turns it off.

**How the text enters the prompt.** Add it to `turnParts`, inside a tag such as `<skill name="…">`. Add that tag to `neutralizeTags` ([`rag.ts:284-286`](../../packages/server/src/rag.ts)), so a document can't imitate it. Follow it with one line from the app: what this chat can do, that the skill gives no extra permissions, and that a step needing a missing tool must be named, not pretended.

With a whole document in the conversation, `turnParts` already goes with the question, after the document ([`chat.ts:471-478`](../../packages/server/src/chat.ts)). Switching skills then doesn't force the document to be read again. That matters: on the 27B model a document of about 20,000 tokens took 44.0 s to read the first time and 1.8 s from the cache **[LOCAL]**.

**Token budget.**

- Up to about 2,500 tokens: accept.
- From 2,500 to 5,000: accept with a warning that long skills often help less.
- Above 5,000, the specification's advice: refuse, and say what to shorten. Never cut silently.

The 2,500 line is a judgement, not a measured limit. Count the skill apart from the 6,144-token history window when the context allows it. When it doesn't, tell the user.

**Linked files.** List them at import with their sizes. The user ticks the ones to include, and they count towards the budget. Only files linked directly from `SKILL.md` are offered. In the study above, only the largest models handled nested references reliably. Fetching the best passage per question with [`passages.ts`](../../packages/server/src/passages.ts) can come later.

**Scripts and missing tools.** Scripts are never run and never copied. The import screen says so. It also looks for signs that the skill needs something the app lacks: a `scripts/` folder, shell blocks, or phrases such as "run" and "write the file". It then shows "Parts of this skill won't work here" with the lines found. This is a hint, not a verdict.

**Trust.** A skill is different from a web page: the user chose to follow it. It is still not trusted with power.

- The full text is shown before a skill is switched on.
- Nothing about approval changes. In tasks, every gate stays.
- A new import with different text is off until the user has seen what changed. MCP servers follow the same rule ([`mcp-mark.ts`](../../packages/server/src/mcp-mark.ts)).
- When an imported skill is used in a task, the Approval Gate names it next to the emails and pages the run has read ([`core/delegation.ts:332-358`](../../packages/core/src/delegation.ts)).
- Skills are off with cloud models in version 1. A skill the user wrote may contain private text.

One risk remains in chat. A bad skill can shape the answer, including a link that carries text in its address. The desktop app opens `https:` links without asking ([`main.ts:288-311`](../../apps/desktop/src/main.ts)).

**Sensitive folders.** Allow skills written in the app. Keep imported ones off. The gates would still hold with an imported skill, but the link risk above matters most there. This is decision 2.

**Where the user finds it.**

- Menu, **Set up → Skills** ([`Escapement.tsx:116-148`](../../packages/web/src/components/Escapement.tsx)): list, add from a folder, write, edit, remove.
- **Options → Skill**, next to Style ([`ComposerOptions.tsx:152-164`](../../packages/web/src/components/ComposerOptions.tsx)), with a tag on the message box that turns it off.
- The receipt names the skill and its version. Existing checks, such as the citation check, still run.

### 3.3 Skills in tasks (second step)

The planner gets the skill in its system text ([`delegation.ts:163-178`](../../packages/server/src/delegation.ts)). Each step gets it in its user message, where examples go today ([`delegation.ts:201-227`](../../packages/server/src/delegation.ts)). Three limits apply:

- A step has at most 16,384 tokens of context and 4,096 tokens per reply ([`delegation.ts:78-80`](../../packages/server/src/delegation.ts)).
- A plan has at most 8 steps, with 4 tools each ([`core/delegation.ts:13-16`](../../packages/core/src/delegation.ts)).
- A task can't ask the user a question while it runs. Skills that start with an interview won't work.

### 3.4 How to measure

The Writing Bench already compares two versions of the app through its real chat, with the same model, seed and cases ([`app-answer.ts`](../../packages/server/src/app-answer.ts), [`core/writing.ts:109-125`](../../packages/core/src/writing.ts), [ADR-0024](../adr/0024-comparing-versions-of-the-app.md)). Add an optional `skill` to a version. Then "with" against "without" is one run.

- Use at least 6 cases. The app gives no verdict below that ([`paired-stats.ts:48`](../../packages/core/src/paired-stats.ts)).
- Prefer facts checked by code over the judge's opinion.
- Include cases the skill is not meant for. That shows whether it does harm.
- Expect "can't tell" often. The last change to writing guidance scored 0.929 before and 0.915 after, within noise.
- Benches must never use a skill unless the version names it.

The bench covers emails, summaries and academic text. It can't judge a skill for another kind of work without new cases.

### 3.5 Leave out of version 1

| Left out | Why |
|---|---|
| Model-picked skills | Untested at 8B, and a way in for outside text |
| Running scripts | No sandbox here fits them |
| Install from a web address, a gallery, automatic updates | The supply-chain risk in 2.4 |
| Skills found in a project folder | A downloaded repository could bring its own instructions |
| Several skills at once | Less gain in SkillsBench, more rules to follow |
| Skills written by the local model | No evidence found that this helps at this size |

---

## 4. Part 2: what `teach` does

Read at commit [`6634aff`](https://github.com/mattpocock/skills/tree/6634aff3416b6cd9cc6ac825ab68349096ff35eb/skills/productivity/teach) (2026-12-19). The licence is MIT, copyright 2026 Matt Pocock. Copying its text means keeping that notice.

The skill is a `SKILL.md` of 9,779 bytes, about 2,750 tokens without the frontmatter. Three format files bring the total to about 4,500. It depends on no other skill. It is marked so that only the user can start it.

It treats the current directory as a course that lasts over many sessions. What it knows about the learner is in files.

### 4.1 Mechanism by mechanism

| What `teach` does | As skill text on a small model? | Verdict | Maps to |
|---|---|---|---|
| **Goal** (`MISSION.md`): why, what success looks like, limits. Asks first if missing, confirms changes | Asking works in chat. Remembering doesn't | **App code**: a short form | New table; precedent: [`lessons.ts`](../../packages/server/src/lessons.ts) |
| **Sources** (`RESOURCES.md`): trusted sources with notes and gaps. "Never trust your parametric knowledge" | No. Chat can't search or open pages | **App code** | Research reports: approved searches, picked pages, citation check ([`research.ts`](../../packages/server/src/research.ts)); PDFs and folders |
| **Learning records**: numbered notes of what was shown to be understood. Covering a topic doesn't count | No. The model can't be sure what it saw last week | **App code**, written from quiz results or the user's own statement | New table |
| **The right level**: choose the next step from the records and the goal | Partly. The model can suggest from a short list of facts | **Both**: code supplies the facts, the model suggests, the user picks | Structured output, as in the research plan |
| **Short lessons**: one win, tied to the goal, knowledge first and then practice | **Yes** | **Skill text**, under about 800 tokens | Part 1 |
| **Lessons as polished HTML files** with shared components | No. A long page exceeds one 4,096-token reply, and quiz results in a file never return to the app | **Drop.** Show lessons as Markdown in the app | [`markdown.tsx`](../../packages/web/src/lib/markdown.tsx), which outputs no raw HTML |
| **Quizzes** with instant feedback, equal-length answers, varied position | No. See 4.2 | **App code**: the model writes items as JSON, code shuffles and shows them | Structured output, a new component |
| **Practice for memory**: recall, spacing, mixing topics | Recall questions yes. Spacing no: nothing reminds anyone | **App code** for dates. Mixing: drop as a default | New due list; [`notices.ts`](../../packages/server/src/notices.ts) |
| **Citations in lessons**, only for pages opened this session | Weak as a rule, strong as a check | **App code**, exists | Citation check, claim check ([`claim-check.ts`](../../packages/server/src/claim-check.ts)) |
| **Reference sheets** for quick lookup | Yes, as a summary | **Skill text**, saved as Markdown | Report saving |
| **Communities** for questions that need experience | Risky: the model may invent names | **Skill text** to say so, search to find them | Web research, approved |
| **Preferences** (`NOTES.md`) | No memory between chats | **App code**: one text field per course | New table |
| **Opening the lesson** from the command line, file numbering | No | **Drop** | Not needed |

### 4.2 What the skill's own project reports

The [companion page](https://github.com/mattpocock/skills/blob/6634aff3416b6cd9cc6ac825ab68349096ff35eb/docs/productivity/teach.md) is open about weak spots:

- The correct answer tended to come first. It cites a contributor who tried to fix this with an instruction: the answer still landed in the first slot 33 times out of 33. It says the real fix is a quiz component that shuffles. The linked issue (#335) could not be opened, so the count is **Unverified**.
- There is no scheduled review and no clear end to a course.
- Invented content has happened.
- Results vary a lot between models.
- There is no step that tests the learner's level first.

These gaps are mostly the parts proposed as app code here. The answer-position problem is general: a study of 10 models found a bias in every one, including models of 4B, 8B and 30B ([2605.01846](https://arxiv.org/abs/2605.01846)). Shuffling in code removes it.

### 4.3 What learning research supports

These studies are about people. None tested this app.

| Finding | Source | What it means here |
|---|---|---|
| Practice testing and spaced practice were rated high utility; mixing topics moderate | [Dunlosky 2013](https://doi.org/10.1177/1529100612453266) **[abstract]** | Build recall and spacing first |
| Rereading was better after 5 minutes, testing after 2 days and a week. Rereading raised confidence | [Roediger & Karpicke 2006](https://doi.org/10.1111/j.1467-9280.2006.01693.x) **[abstract]** | Feeling sure is not a learning record |
| Spaced recall beat massed recall (g = 0.74). Growing gaps were not clearly better than equal gaps (g = 0.034) | [Latimier 2020](https://doi.org/10.1007/s10648-020-09572-8) **[abstract]** | A simple schedule is enough |
| The best gap depends on how long you want to remember: 20–40% of a one-week delay, 5–10% of a one-year delay | [Cepeda 2008](https://doi.org/10.1111/j.1467-9280.2008.02209.x) **[abstract]** | Ask "until when?" |
| Short answers taught more than multiple choice | [McDaniel 2007](https://doi.org/10.1080/09541440701326154) **[abstract]** | Ask for recall first |
| Feedback raised correct answers and reduced errors picked up from wrong options | [Butler & Roediger 2008](https://doi.org/10.3758/MC.36.3.604) **[abstract]** | Always show the answer and its source |
| Mixing topics helped overall (g = 0.42), but not for expository text, and hurt for words (g = −0.39) | [Brunmair & Richter 2019](https://doi.org/10.1037/bul0000209) **[abstract]** | Don't mix by default |
| With a plain chat tutor, practice scores rose 48%, then exam scores fell 17% once it was taken away. A guarded tutor mostly avoided the loss | [Bastani 2025](https://doi.org/10.1073/pnas.2422633122) **[abstract]**, about 1,000 pupils, **[large]** | Ask before telling. Don't hand over answers |
| Being good at a subject did not make a model good at teaching it. Tutoring got harder in longer conversations | [2502.18940](https://arxiv.org/abs/2502.18940) **[abstract]** | Keep sessions short and let code hold the structure |

**Grading is the open question.** I found no direct evidence that 8–27B models grade short answers reliably. So the learner should compare their answer with the source and mark it themselves. The model may suggest a mark, not record one.

### 4.4 Would `teach` work unmodified through Part 1?

**No.** It would import, and it would change the tone. It would not run a course.

In chat:

- It would fit only in the warning range: about 2,750 tokens, or about 4,500 with its format files.
- There are no file tools, so no goal, records, lessons or notes are saved. A small model may claim that it saved them (**Inference**).
- There is no web tool, so its own rule against teaching from memory can't be met.
- Raw HTML is not displayed, and a lesson can't be opened.
- The next conversation starts from nothing.

As a task, with web research on, it would get further. Steps could search and write files, each with approval. It would still break:

- It can't interview the user during a run.
- One reply is too short for a polished HTML lesson.
- Its text would be repeated in every step, next to the sources.
- Quiz answers would never come back, so the records would have no evidence.
- Nothing would bring the learner back on the right day.

A short adapted version, only about how to write a lesson, would work as a skill. It would be a writing style, not a teacher.

### 4.5 Proposal: "Learn", in two steps

**Step A: Quiz me on this document.** The user has a PDF, a report or a folder file open.

1. The app picks passages in code. The model writes one question per passage, with a model answer and the exact sentence that supports it, as JSON.
2. Code drops an item when that sentence is not in the passage.
3. The user types an answer from memory. Then the app shows the model answer and the source page.
4. The user marks it: knew it, partly, or not.
5. The app sets the next date by a fixed rule. A miss comes back soon, a success later, never past the date the user needs it for.
6. A due list opens from the menu. At most one notice a day, and only if the user turns it on.

Multiple choice is a fallback for people who don't want to type. Code shuffles the options.

The existing scheduler can't do step 5: it only starts tasks ([`schedules.ts`](../../packages/server/src/schedules.ts)). Due dates need their own small table.

**Step B: a course.** Add a goal form, a short starting check, sources through the research flow, one short lesson at a time, and records built from step A's results. The app suggests the next topic with a reason, and the user decides. Build it only if step A gets used.

**How to measure.**

- **Items:** on documents with known facts, count the questions whose answer is right and supported by the source. Read a sample by hand.
- **Learning:** the share remembered at the first review after a week or more, not the score on the day.
- **Use:** whether due reviews get done at all.

**Risks.** A wrong model answer gets memorised, so the source sentence must always be shown and a bad item must be one click to remove. A growing pile of reviews puts people off, so cap it per day. Items from sensitive folders must stay inside the app and out of notices.

---

## 5. Order of work

| Step | Work | Size | Needs |
|---|---|---|---|
| 1 | Skill schema, import and editor, storage, picker, prompt text, receipt line | M | Decisions 1–4 |
| 2 | `skill` in the version comparison | S | 1 |
| 3 | Quiz from a document, self-marking, due list | M | Decision 5 |
| 4 | Skills in tasks, named on the Approval Gate | S–M | 1, and a result from 2 |
| 5 | Course: goal, sources, lessons, records | M | 3, and signs that it is used |
| 6 | Rules that offer a skill | S | 1, and a few skills in use |

Steps 1 and 3 don't depend on each other. If learning matters more than general skills, start with 3.

## 6. Decisions for the user

1. **Storage.** A copy in the app's database (recommended), or a folder you can edit with other tools. The folder needs change detection.
2. **Sensitive folders.** Only skills written in the app (recommended), all skills, or none.
3. **Model-picked skills.** Never, or revisit once the benches can test it on your own models (recommended: revisit, always with approval).
4. **YAML.** Add the `yaml` package (recommended, because real skills use multi-line descriptions), or write a tiny reader that refuses some of them.
5. **Learning as a feature.** Is it wanted at all? It is a new area next to email, research and writing. If yes, start with step A only (recommended).
6. **Starter skills.** Ship none (recommended until step 2 shows that one helps), or a few written for this app.

## 7. What to avoid

| Avoid | Why |
|---|---|
| Claiming that skills make the model smarter | They add steps and facts. In one test a 30B model got worse |
| Shipping `teach` as it is | Most of its instructions name things that chat can't do |
| Asking the model to shuffle answers | Code does it perfectly for free |
| Recording "learned" because a lesson was shown | Being shown something is not evidence of knowing it |
| Points, streaks and badges | Nothing reviewed here supports them |

## 8. Not verified

- No skill was loaded into this app. How the user's own models follow one is unknown.
- No evidence was found for 8B models choosing among skills, or for any small model deciding that no skill applies.
- No evidence was found that 8–27B models write good quiz items or grade short answers reliably.
- Issue #335 in the skill's repository could not be opened.
- The Open WebUI documentation page could not be read. Its behaviour comes from the source code.
- Most of the learning research was read as abstracts, so details of method were not checked.

## 9. Sources

**Read in the body or in source code** (papers marked * in excerpts only)
- Agent Skills: [specification](https://agentskills.io/specification), [client guide](https://agentskills.io/client-implementation/adding-skills-support), best practices, descriptions and most of the evaluation guide; reference validator at [`83021e2`](https://github.com/agentskills/agentskills/tree/83021e2be457a9b6679148719c1f6074f0ad975e/skills-ref).
- `teach`, its format files and companion page: [mattpocock/skills at `6634aff`](https://github.com/mattpocock/skills/tree/6634aff3416b6cd9cc6ac825ab68349096ff35eb), MIT.
- Ollama: [`agent/skills.go`](https://github.com/ollama/ollama/blob/4594b8afa0b82a8ba7eccb87d53c16a7a65ef0af/agent/skills.go), [`agent/tools/skill.go`](https://github.com/ollama/ollama/blob/4594b8afa0b82a8ba7eccb87d53c16a7a65ef0af/agent/tools/skill.go).
- Open WebUI: [`skill_files.py`](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/utils/skill_files.py), [`middleware.py`](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/backend/open_webui/utils/middleware.py). It has its own licence with a branding clause, so no code should be copied.
- goose: [`skills/operation.rs`](https://github.com/aaif-goose/goose/blob/2c15ebd09365436b0e81a1d482f0e9bfef1708f8/crates/oi-kit-agent/src/skills/operation.rs), Apache-2.0.
- Papers: [2602.16653](https://arxiv.org/abs/2602.16653), [2602.12670](https://arxiv.org/abs/2602.12670)*, [2507.11538](https://arxiv.org/abs/2507.11538)*, [2605.01846](https://arxiv.org/abs/2605.01846)*, [2602.06547](https://arxiv.org/abs/2602.06547)*.

**Read as abstracts**
- Skills and security: [2601.10338](https://arxiv.org/abs/2601.10338), [2603.16572](https://arxiv.org/abs/2603.16572).
- Tutoring by models: [2502.18940](https://arxiv.org/abs/2502.18940), [Bastani 2025](https://doi.org/10.1073/pnas.2422633122).
- Learning: Dunlosky 2013, Roediger & Karpicke 2006, Latimier 2020, Cepeda 2008, McDaniel 2007, Butler & Roediger 2008, Brunmair & Richter 2019. Links are in the table in 4.3.
