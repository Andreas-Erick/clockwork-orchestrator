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

## Memory and workspace RAG

- **Bounded history.** Older turns are folded into an inspectable
  "episodic ledger" (goal, constraints, facts) so the active window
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
- **Risk warning.** Plans that read untrusted content and can send
  data out (shell, MCP) are flagged before they start.
- **Sensitive workspaces** gate every call, reads included, and are
  never indexed.
- **Revert** restores the exact pre-run bytes of every edited file.
  Shell side effects (installs, generated files) can't be undone, and
  the button says so.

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

## Test my model (A/B)

Runs a fixed set of cases twice on your model, once raw and once with
the compound techniques above, and reports pass rate, tokens and
time for each.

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
