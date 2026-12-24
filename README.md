<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/logo-light.svg" />
    <img alt="Clockwork Orchestrator" src="docs/assets/logo-light.svg" height="72" />
  </picture>
</p>

<p align="center">
  Chat with local AI models and delegate multi-step work that you approve one change at a time, on your own GPU.
</p>

<p align="center">
  <a href="https://github.com/Andreas-Erick/clockwork-orchestrator/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Andreas-Erick/clockwork-orchestrator/actions/workflows/ci.yml/badge.svg" /></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue" /></a>
  <img alt="Node 24.15+" src="https://img.shields.io/badge/node-%E2%89%A524.15-339933" />
  <img alt="Web, Windows desktop and Android" src="https://img.shields.io/badge/platform-web%20%7C%20windows%20%7C%20android-555" />
</p>

![Chat view: chat, delegate and engine status](docs/assets/screenshot-desk.jpg)

Clockwork Orchestrator is a local-first workbench for
[Ollama](https://ollama.com), llama.cpp, LM Studio and vLLM. One
TypeScript codebase ships a web app and a Windows desktop app.
Inference and your files stay on your machine; the only network
calls are the opt-in AI News scan, model downloads, MCP servers
you configure yourself, Gmail if you connect it, and web research
for tasks you start with it (each call approved).

There is also a small, separate [Android app](#android-app) that runs
a model on the phone itself.

## Why it exists

- **Small local models fail on long tasks.** Delegated work is split
  into single-step subtasks, each verified by a deterministic check
  (a file exists, a command exits 0), never by the model grading
  itself.
- **A 24 GB GPU fits one big model at a time.** The app owns
  scheduling: one FIFO per engine, with model-swap cost shown in the
  UI instead of a mystery stall.
- **Agents that edit files need a human in the loop.** Every change
  previews its diff or command and waits for you. Press `A` approve,
  `E` edit, `D` deny. Pre-change snapshots give 1-click Revert.

## Features

- **Guided first run**: a Get started checklist detects or starts
  Ollama, recommends one model that fits your GPU and downloads it
  with progress. You can type while it downloads; the message sends
  when the model is ready.
- **Chat with thinking modes** (`Auto`, `Instant`, `Balanced`,
  `Deep`) and a per-reply "How this answer was made" note, with the
  technical details one click away.
- **Sandboxed compute tools**: `compute_js` / `compute_sql` run in a
  permission-locked child process, so math and data answers are
  calculated, not guessed.
- **Workspace RAG** on SQLite FTS5 (+ optional embeddings) with
  `[file:line]` citations.
- **Delegation** with plan review, approval gates, a lethal-trifecta
  warning, sensitive workspaces and Revert. Optional **Gear Train**
  roles: steps run on a fast worker model, and steps that fail their
  checks go to a larger model in one batch, so it loads once.
  Independent read-only steps can share the engine.
- **Per-model sampling profiles** taken from each lab's model card
  (Qwen, Gemma, Mistral, DeepSeek-R1, gpt-oss, Phi-4), shown on every
  receipt. Malformed tool calls go back to the model as fixable errors.
- **Regression Bench** (in the app: Menu, Compare and test models): save chat
  answers and task plans as test questions,
  grade them with deterministic checks, and keep every run per model,
  quant, profile and engine version. Models that pass earn a
  Chronometer Certificate, which asks for a re-run when the engine
  changes. The **Regulator** compares each model's stated confidence
  with its real pass rate, and the **Horologist** proposes prompt
  changes that are kept only when the bench shows a real gain.
- **MCP** over stdio and Streamable HTTP, speaking both the 2025-11-25
  and the stateless 2026-07-28 revisions, with every server's tools
  pinned by fingerprint and quarantined if they change.
- **PDFs**: attach a paper, report or book in chat, or keep PDFs in a
  project folder: search cites the page (`paper.pdf#page=3`), and tasks
  can read and search them. Scanned pages are read by a local vision
  model (OCR) once, cached, and marked as OCR so you can check them.
  A document stays with its chat until you remove it, so follow-up
  questions work, and tables can be read from the page image.
- **Statement check**: after a summary, academic answer or research
  report, each statement is compared with the passage it rests on. The
  receipt says how many look supported and quotes the rest.
- **Web research, per task**: tick "Web research" when giving the AI a
  task and it can search OpenAlex, arXiv and Wikipedia (or the web, with
  your own Brave key) and read pages; every search and page read asks
  you first, showing exactly what leaves your PC.
- **Academic mode (IEEE)**: answers cite only the sources you give
  (folder PDFs or an attachment) as [1, p. 6] with a References list;
  every citation is checked in code against the sources and pages the
  model was shown, with one repair pass, and leftovers shown on the receipt.
- **Writing Bench** (in the app: Menu, Compare and test models): measure your models on your own writing tasks
  (email, summaries, research, academic writing). A
  judge model answers a yes/no checklist per answer, banned phrases are
  checked by code, and your blind A/B choices have the final word. It
  can also compare two versions of the app itself: better, worse or
  can't tell.
- **Research reports**: a question becomes sub-questions and searches
  you approve, with one extra round for what is still open, then a cited
  report written from the passages that answer each part.
- **Skills**: switch on your own instructions for a chat, or import a
  folder with a `SKILL.md`. You read the full text first, scripts are
  never run, and "Compare app versions" shows whether a skill helps
- **Quiz me**: questions from a PDF or text file, each tied to a
  sentence that code found in the document. What you miss comes back
  the next day, what you know comes back after longer gaps
- **Gmail** (optional): delegated runs can search and read your mail,
  and, after you approve each one, add labels, archive and save reply
  drafts. Nothing is ever sent or deleted. Drafts you rewrite become
  examples for the next one, and label changes you correct or confirm
  are shown as "you usually chose…"; you can see and delete both.
- **Scheduled tasks**: a task can start on its own, for example
  sorting your inbox at 08:00, also with the window closed. Label
  changes and drafts are kept for one review page, and nothing reaches
  your mailbox before you say yes.
- **Quick to reach**: `Ctrl+Shift+Space` opens the desktop app ready
  to type, files can be dropped or pasted, and search looks inside
  your old chats.
- **Observability**: optional OpenTelemetry GenAI spans to a local
  collector (no message content by default, never for sensitive
  workspaces), and a "where the time went" breakdown on each reply.
- **Models & engines**: VRAM breakdown, model catalog fitted to your
  GPU, one-click engine start with `q8_0` KV cache.
- **Test my model**: the same questions and documents, answered by the
  model alone and by Clockwork, checked by code. Wrong answers and
  honest "I don't know" answers are counted apart (`Ctrl+Shift+L`).
- **Answers from memory are marked**: a reply that states names, dates
  or figures without a source says so, with a button to look it up.
- **Local means local**: Ollama's cloud models are never chosen
  automatically and are refused for files, folders, email and tasks.
- **AI News**: on demand, ranks current open-weight models per task
  from 9 allowlisted sources (`Ctrl+Shift+I`).
- **3D ops floor** (Three.js) where agents walk between stations and
  you approve gates in place (`Ctrl+Shift+3`).

Details for each: [docs/features.md](docs/features.md).

![The 3D ops floor](docs/assets/screenshot-3d-floor.jpg)

## Quickstart

Needs Node 24.15+. No engine or model is required beforehand: the
home screen walks you through installing or starting
[Ollama](https://ollama.com/download) and downloading a model that
fits your GPU.

```powershell
npm install
npm run build -w @co/web
npm start
```

Open http://127.0.0.1:4317. The first start prints a one-time
sign-in link; open it once.

<details>
<summary><b>Desktop app (Windows)</b></summary>

```powershell
npm run build -w @co/web
npm run icons
npm run dev:desktop
```

Desktop and Start Menu shortcuts that launch the built app:

```powershell
npm run build
npm run icons
npm run shortcut
```

Windows shows the app's notices only when it was started from one of
these shortcuts.

</details>

<details>
<summary><b>Development with hot reload</b></summary>

```powershell
# terminal 1
$env:CO_ALLOWED_ORIGINS = "http://localhost:5173"
npm run dev:server
# terminal 2, then open http://localhost:5173
npm run dev:web
```

</details>

<details>
<summary><b>Configuration</b></summary>

All settings are optional environment variables; see
[.env.example](.env.example) for every one with its default.

- `CO_HOST` / `CO_PORT`: bind address, `127.0.0.1:4317` by default.
- `CO_TOKEN`: required for any non-loopback `CO_HOST` (16+
  characters). On loopback the server generates one and keeps it in
  `data/local-token`.
- `CO_LOOPBACK_AUTH=off`: loopback without a token (Host, Origin and
  Fetch-Metadata checks still apply).
- `CO_*_URL`: where each engine listens.
- `LOG_LEVEL`: `debug`, `info` (default), `warn` or `error`.

</details>

<details>
<summary><b>Logs and troubleshooting</b></summary>

- **Web / `npm start`:** the server writes structured JSON lines to
  the terminal (stderr), with secrets redacted.
- **Desktop app:** server, main-process and window errors go to
  `%APPDATA%\@co\desktop\logs\clockwork.log` (5 MB, plus one older
  file). The "server stopped unexpectedly" dialog shows this path;
  attach the file to a bug report.

</details>

## Android app

`apps/android` is a standalone chat app. The model runs on the phone,
through [LiteRT-LM](https://github.com/google-ai-edge/LiteRT-LM), and
works without internet once it is downloaded. Chats stay on the phone.
It doesn't connect to the desktop app, and has no folders, tasks or
Gmail. It needs Android 12 or newer on a 64-bit ARM phone.

```sh
cd apps/android        # needs the Android SDK and Java 21 or newer
./gradlew assembleRelease
adb install app/build/outputs/apk/release/app-release.apk
```

## Architecture

```mermaid
flowchart TD
  subgraph Clients
    UI["web: React UI"]
    DT["desktop: Electron"]
  end
  UI -->|HTTP + SSE| S["server: node:http API"]
  DT -->|utilityProcess| S
  S --> SCH["Engine scheduler"]
  S --> DEL["Delegation + gates"]
  S --> DB[("node:sqlite")]
  SCH --> PR["providers: registry"]
  PR --> ENG["Ollama · llama.cpp<br/>LM Studio · vLLM"]
```

Dependencies point one way: `core` (Zod contracts, state machines)
← `providers` ← `server`; `web` and `desktop` import only `core`.

- **`packages/core`**: schemas, task state machines, model sizing,
  the `ModelProvider` port.
- **`packages/providers`**: Ollama (native API) and OpenAI-compatible
  adapters behind one typed registry.
- **`packages/server`**: HTTP/SSE API, SQLite store, scheduler,
  delegation, tools, RAG, sandbox, MCP client.
- **`packages/web`**: React UI and the Three.js floor.
- **`apps/desktop`**: Electron shell, tray, global hotkey.

## Key decisions

Each is written up as an ADR with the alternatives that lost.

- [0001](docs/adr/0001-loopback-server-with-defence-in-depth.md)
  Loopback-only server with Host/Origin/Fetch-Metadata checks and a
  token.
- [0002](docs/adr/0002-node-sqlite-without-an-orm.md) Built-in
  `node:sqlite`, hand-written SQL, forward-only migrations.
- [0003](docs/adr/0003-sandboxed-compute-in-a-permission-locked-process.md)
  Model-written code runs in a `--permission` child process.
- [0004](docs/adr/0004-human-approval-gate-for-mutating-tools.md)
  A human approval gate on every mutating tool call.
- [0005](docs/adr/0005-app-owned-engine-scheduler.md) The app, not
  the engine, owns request scheduling.
- [0006](docs/adr/0006-typescript-type-stripping-without-a-build-step.md)
  The server runs TypeScript directly via Node type stripping.
- [0007](docs/adr/0007-gear-train-batched-escalation.md) A fast worker,
  with failed steps escalated to a larger model in one batch.
- [0008](docs/adr/0008-movement-profiles-at-the-provider-seam.md)
  Per-model sampling profiles and grammar-safe schemas, applied once at
  the provider seam.
- [0009](docs/adr/0009-gmail-connector-read-label-draft.md) A Gmail
  connector that reads, labels and drafts, but never sends.
- [0010](docs/adr/0010-pdf-text-extraction-in-a-worker.md) PDF text
  extraction with pdf.js in a terminable worker.
- [0011](docs/adr/0011-writing-bench-checklist-judge-and-blind-choices.md)
  A Writing Bench graded by a checklist judge and blind human choices.
- [0012](docs/adr/0012-academic-mode-checked-ieee-citations.md)
  Academic mode with deterministically checked IEEE citations.
- [0014](docs/adr/0014-per-task-web-research-with-approved-calls.md)
  Per-task web research, every call approved.
- [0021](docs/adr/0021-documents-stay-with-the-conversation.md)
  Documents stay with the conversation, in front of it.
- [0022](docs/adr/0022-claims-checked-against-their-passage.md)
  Claims checked against their passage with one token.
- [0023](docs/adr/0023-reports-read-whole-pages-and-one-gap-round.md)
  Reports read whole pages and get one gap round.
- [0024](docs/adr/0024-comparing-versions-of-the-app.md)
  Comparing versions of the app, with "can't tell" as a result.
- [0025](docs/adr/0025-learning-from-the-users-edits.md)
  Learning from the user's edits, by example only.
- [0026](docs/adr/0026-models-that-run-elsewhere.md)
  Models that run on Ollama's servers are refused by default.
- [0027](docs/adr/0027-answers-from-memory-are-marked.md)
  Answers that rest on the model's memory are marked.
- [0028](docs/adr/0028-sorting-email-from-the-users-own-decisions.md)
  Sorting email from the user's own decisions, as a second opinion.
- [0029](docs/adr/0029-thinking-about-documents.md)
  Thinking before answering questions about a document, as measured.
- [0030](docs/adr/0030-scheduled-email-is-reviewed-once.md)
  Scheduled email work is finished first and reviewed once.
- [0031](docs/adr/0031-standalone-android-app.md)
  The Android app stands alone and runs its own model.

## Goals and non-goals

**Goals:** usable on one consumer GPU; every agent action visible
and reversible where possible; works offline; any engine plugs in.

**Non-goals (for now):** cloud model APIs, multi-user hosting,
macOS/Linux desktop builds, an installer and auto-update.

## Extending it

- **New engine:** implement `ModelProvider` (or reuse the
  OpenAI-compatible adapter), add one entry to
  [`registry.ts`](packages/providers/src/registry.ts) and its id to
  `ProviderId`. The compiler and the shared
  [contract tests](packages/providers/test/contract.test.ts) then
  require a fixture and enforce the behaviour.
- **New tool:** one `define()` entry in
  [`tools.ts`](packages/server/src/tools.ts), declaring `mutating`,
  `ingestsUntrusted` and `egress`. A test keeps those flags in step
  with the plan-risk check.
- **External tools:** register stdio or HTTP MCP servers under
  Folders → Extra tools; their calls go through the same approval
  gate.

## Quality

```powershell
npm run check
```

Strict `tsc` over all workspaces plus Vitest in shuffled order
(reproduce a failing order with `VITEST_SEED=<seed>`). Tests fake
only the transport (real HTTP fake servers), never the unit under
test. Each bug fix lands with a regression test that fails without
it. CI runs the same gate on Windows and Ubuntu.

## Security

The server binds to loopback, checks Host/Origin/Fetch-Metadata on
every request and requires a token. Paths are resolved with
`realpath` inside the workspace, commands run without a shell (and,
if you choose, in a Docker container), and model-written code runs in
a sandbox. See [SECURITY.md](SECURITY.md)
to report a vulnerability.

## License

[MIT](LICENSE). The 3D models and textures in
`packages/web/public/office/` were generated with Higgsfield for
this project.
