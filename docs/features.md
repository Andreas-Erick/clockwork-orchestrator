# Features in depth

The README lists what Clockwork Orchestrator does; this page explains
how each part works. Bracketed references such as `[MI] p.14` in the
code point at the research summarised in
[research/design-research.md](research/design-research.md).

## First run

- **Get started checklist.** Until a chat model is available, the
  home screen shows three steps that tick themselves off: start the
  installed engine (or download Ollama; the app re-checks every 5 s),
  download the one catalog model recommended for the detected GPU
  (the most capable everyday model that fits, or the smallest when no
  GPU is detected), and say hello.
- **Type during setup.** A chat message sent before a model is ready
  is held and sent automatically once one is; a finished download is
  confirmed in the app.
- **Plain language first.** Labels use everyday words; the technical
  terms (RULER, KV cache, RAG modes, CRAG) stay available in tooltips
  and a collapsed "Technical details" section of each receipt.

## Chat

- **A plain message box.** Text, Attach, Options and Send. Thinking
  time, your folder, the writing style and "Do this as a task" are
  under Options, and whatever is switched on shows as a tag you can
  remove. After a task starts, the next message is chat again.
- **Suggestions.** When a message sounds like a task, something to
  repeat, a research report or a text to edit, one line offers that.
  Fixed rules on this PC decide (English wording only), and nothing
  switches without your click.
- **Thinking modes.** `Auto` picks between `Instant` (thinking off),
  `Balanced` and `Deep` from the prompt. Thinking that starts to loop
  is stopped mid-stream, and hard logic gets a decode-time "Wait"
  budget instead of an unbounded one.
- **Sandboxed compute.** When a question needs exact arithmetic or
  data aggregation, the model can call `compute_js` or `compute_sql`.
  Both run in a short-lived child process under Node's permission
  model, with no filesystem, network or child-process access (see
  [ADR-0003](adr/0003-sandboxed-compute-in-a-permission-locked-process.md)).
- **Code verification.** Fenced JSON, JavaScript and SQL in a reply
  are checked with real parsers; on `Deep` (or when asked) a syntax
  error triggers one repair pass.
- **Receipts.** Each reply's "How this answer was made" note records
  the thinking level, calculations, code checks and file sources.

- **Files.** Drop a file on the chat or paste it into the message box.
  A file that isn't a PDF or text is refused with the reason.
- **Searching old chats.** The search in Chats looks through titles,
  messages and attached file names (SQLite FTS5, on this PC). A result
  shows the passage and opens the chat at that message.

## Skills

- **Your own instructions, per chat.** Write them, or import a folder
  with a `SKILL.md`. The import shows everything the AI will read, and
  a new version shows what changed before it replaces the old one.
- **Text only.** Scripts are never copied or run, and tools a skill
  asks for are not granted.
- **Limits.** Above 5,000 tokens a skill is refused, never cut.
  Imported skills are off in sensitive folders, and all skills are off
  with cloud models.
- **Does it help?** "Compare app versions" in the Writing Bench can use a
  skill on one side only (see
  [ADR-0032](adr/0032-skills-are-chosen-text.md)).

## Quiz me

- **Questions from a document.** The model writes them, and code drops
  any whose quote is not in the text. Each answer comes with the
  quote and its page.
- **You mark yourself**, and the app plans the repeats: 1, 3, 7, 14,
  30, 60 and 120 days, or until a day you choose. At most 20 repeats a
  day (see [ADR-0033](adr/0033-quizzes-the-app-schedules.md)).

## Memory and workspace RAG

- **Bounded history.** Older turns are folded into an inspectable
  "episodic ledger" (goal, constraints, facts;
  standing rules are kept in your own words, see
  [ADR-0035](adr/0035-standing-rules-outlive-their-message.md)) so the active window
  stays within what small models handle well.
- **Large attachments** are processed chunk by chunk and the relevant
  facts extracted before answering.
- **Hybrid retrieval.** Indexed workspaces are searched with SQLite
  FTS5 `bm25()`, plus dense embeddings when a local embedding model is
  installed, fused with Reciprocal Rank Fusion (`k = 10`). Chunks
  carry a contextual header, retrieval is capped at 8 chunks, and a
  relevance gate makes the model say so when nothing matched. Answers
  cite `[file:Lstart-Lend]`.
- Credential files (`.env`, keys, `.ssh/`) are never indexed or read.

## Delegation

- **Repo Scout** gives the planner the workspace tree and scripts
  without spending tokens.
- **Plans** are reviewed and editable before anything runs. Each step
  gets at most 4 tools, 8 iterations and a 20K-token budget, and a
  deterministic acceptance check.
- **Tools:** `fs_list`, `fs_search`, line-range `fs_read`, `fs_edit`,
  `fs_write`, `shell` (argv, no shell), plus MCP servers (stdio or
  HTTP), narrowed per task when there are many.
- **Approval gates.** Every mutating call shows its diff or argv.
  `A` approves, `E` edits the arguments inline and approves, `D`
  denies, optionally saving the correction as a workspace "instinct"
  that later plans receive.
- **Commands in a container (optional).** A folder can run its
  commands and check commands in a throwaway Docker container (Node 24
  or Python 3) that sees only that folder and has no internet unless
  you allow it on the approval card. If Docker isn't ready, the command
  waits on its card and never runs on the PC instead (see
  [ADR-0034](adr/0034-commands-in-a-container.md)).
- **Risk warning.** Plans that read untrusted content and can send
  data out (shell, MCP) are flagged before they start.
- **Sensitive workspaces** gate every call, reads included, and are
  never indexed.
- **Revert** restores the exact pre-run bytes of every edited file.
  Shell side effects (installs, generated files) can't be undone, and
  the button says so.
- **Gear Train (optional).** Pick a fast worker model and a larger
  escalation model. Steps run on the worker; a step that fails its
  check twice, reports it is blocked, repeats the same tool call three
  times or keeps sending malformed calls is handed to the escalation
  model, together with every step that waits on it, in one batch at
  the end, so the larger model loads once. Steps without a check are
  also escalated when the worker's confidence is below that model's
  measured threshold (see the Regulator).
- **Parallel benches.** Plans can say which earlier steps a step needs.
  Read-only steps whose inputs are ready can share the engine when it
  has spare slots (llama.cpp `-np`, Ollama `OLLAMA_NUM_PARALLEL`) and
  free VRAM for their KV caches. Changing steps always run alone.
- **Malformed tool calls** (invalid JSON arguments) are repaired when
  the fix is unambiguous (code fence, trailing comma, one missing
  brace) and otherwise sent back to the model as an error it can fix.

## Scheduled tasks

- **Staying available.** With a schedule on, closing the desktop
  window leaves the app next to the clock; the first time, it asks.
  "Start when I sign in to Windows" is off until you turn it on. A run
  missed while the PC was off starts later, within 12 hours.
- **One review.** A scheduled run sets label changes and drafts aside
  and carries on. The review page groups the labels, shows each draft
  in full, says when a newer message has arrived since, and lists the
  emails it left alone. File changes and web calls still wait for you
  during the run (see
  [ADR-0030](adr/0030-scheduled-email-is-reviewed-once.md)).
- **Notices.** One per run that finished, failed or needs you, and it
  opens that run.
- **What came of it** (in Tasks) counts the last four weeks: tasks
  finished and failed, starts on time and late, drafts and labels kept,
  changed and refused. It is counted from data on this PC and sent
  nowhere.
- **The shortcut** (`Ctrl+Shift+Space`) can be changed on the home
  screen, for when another program already uses it.

## Engines

- One typed registry covers Ollama (native API, which can set
  `num_ctx`) and OpenAI-compatible servers (llama.cpp, LM Studio,
  vLLM).
- The Models & engines sheet shows VRAM by model, KV cache and other apps, and
  warns before a load would spill into shared memory.
- Starting an engine from the app applies `q8_0` KV cache and
  FlashAttention, and refuses configurations that expose it to the
  LAN.
- A curated catalog lists models that fit the detected GPU (after
  reserving memory for Windows), with one recommendation first.
- An optional co-tenancy mode lowers engine process priority so the
  desktop stays responsive.
- **Movement Profiles** apply each model family's recommended sampling
  and system-prompt conventions from its model card. Structured
  outputs are compiled for the engine's grammar (llama.cpp gets a
  flattened schema it can enforce). The profile in use is shown on
  each receipt.
- **llama.cpp launch presets:** Standard, Fast edits (draft-free
  speculative decoding with `--spec-type ngram-mod`), Reranker
  (`--reranking`, which adds a reranking stage to workspace RAG) and
  Parallel benches (`-np` with a unified KV cache).
- **Tracing (optional).** Set `CO_OTLP_ENDPOINT` to a local
  OpenTelemetry collector to get GenAI spans for chat turns and tasks.
  Message content is not exported unless
  `OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT` asks for it, and never
  for sensitive workspaces.
- **MCP servers** are pinned by a fingerprint of their launch command
  and tool list. If either changes, the server's tools are quarantined
  until you review the difference and accept it.

## Regression Bench

In the app: Menu, Compare and test models, My test questions (`Ctrl+Shift+G`). A "test question"
there is a golden case here, and "Passed your tests" is a Chronometer
Certificate.

Pin a chat answer or a finished run's plan as a golden test case and
grade it with deterministic checks (contains, pattern, number within a
tolerance, valid JSON, code that checks out, plan shape, report
outcome). Every run is stored per model, quant, sampling profile and
engine version, and compared with the previous one case by case.

- **Chronometer Certificate:** a model that passes 80% of the golden
  set is certified for that engine version. A new engine release, a
  profile change or new cases ask for a re-run.
- **Regulator:** compares each model's stated confidence (from token
  log-probabilities) with how often its checks actually pass, and sets
  the Gear Train's confidence threshold from that measurement.
- **Horologist:** proposes extra instructions for the planner or
  report prompt aimed at the most common failure type, re-runs the
  cases several times, and offers a change only when the paired
  results clear a sign test. You accept it; nothing changes on its own.

## Test my model (A/B)

Asks your model the same questions twice: once on its own, with the
engine's default settings, and once through Clockwork's own chat. Both
sides get the same question and the same document. Most questions are
about short invented documents: find a fact, combine two pages, or
notice that the answer isn't there. The rest are calculations and SQL.
Code checks the answers, so there is no grading model. Wrong answers
and honest "I don't know" answers are counted apart, tokens and time
are shown beside the result, and the verdict is "can't tell" unless the
95% interval rules out chance.

## AI News

On demand only (no background traffic), the server queries 9
allowlisted sources: llama.cpp, Ollama and vLLM releases, the Aider
coding leaderboard, Hugging Face verified labs, daily papers and
blog, arXiv and Hacker News. It ranks open-weight models for a task,
filtered by what fits your VRAM, with one-click Ollama downloads.
Redirects are followed by hand so every hop is checked against the
allowlist.

## 3D ops floor

A Three.js hall where eight specialist agents walk between benches,
type onto virtual monitors and gather at the GPU core, whose speed
follows real tokens per second. Pending approvals pulse at their
station and can be decided in 3D. An Eco mode caps the frame rate to
leave GPU headroom for the model; a custom `.glb` avatar can replace
the agents.

Light and reflections are built to run on a laptop's integrated graphics:
brass, glass and polished wood reflect a small captured copy of the hall,
contact shadows and the aisle's pools of light are baked into the floor
once, and there are no shadow maps or post-processing passes. A back-lit
tower clock behind the GPU core shows the local time.

The hall is furnished with generated models (each drawn procedurally
until its file loads, and repeated pieces share one copy in GPU
memory): brass chandeliers and pilaster sconces, a coffered ceiling,
walnut wainscot, arched windows onto a dusk city, entrance doors, a
bookcase, floor globe, card catalogue, potted palms and a desk lamp on
each bench. Some details follow real activity: gear trains on the back
wall turn with the model's generation speed, a split-flap board above
the dais lists what each station is doing, and a pneumatic tube sends a
capsule to a station when it starts work. The placements live in
`lib/hall-layout.ts` and are tested to keep the aisle walkable and the
camera views of the core unobstructed.
