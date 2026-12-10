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
  <img alt="Web and Windows desktop" src="https://img.shields.io/badge/platform-web%20%7C%20windows-555" />
</p>

![The Desk: chat, delegate and engine status](docs/assets/screenshot-desk.jpg)

Clockwork Orchestrator is a local-first workbench for
[Ollama](https://ollama.com), llama.cpp, LM Studio and vLLM. One
TypeScript codebase ships a web app and a Windows desktop app.
Inference and your files stay on your machine; the only network
calls are the opt-in AI Radar, model downloads and MCP servers you
configure yourself.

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

- **Chat with effort modes** (`Auto`, `Instant`, `Balanced`, `Deep`)
  and a per-reply receipt of what the engine did.
- **Sandboxed compute tools**: `compute_js` / `compute_sql` run in a
  permission-locked child process, so math and data answers are
  calculated, not guessed.
- **Workspace RAG** on SQLite FTS5 (+ optional embeddings) with
  `[file:line]` citations.
- **Delegation** with plan review, approval gates, a lethal-trifecta
  warning, sensitive workspaces and Revert.
- **Engine strip**: VRAM breakdown, model catalog fitted to your GPU,
  one-click engine start with `q8_0` KV cache.
- **A/B Intelligence Lab** comparing raw vs. compound inference on
  your hardware (`Ctrl+Shift+L`).
- **AI Radar**: on demand, ranks current open-weight models per task
  from 9 allowlisted sources (`Ctrl+Shift+I`).
- **3D ops floor** (Three.js) where agents walk between stations and
  you approve gates in place (`Ctrl+Shift+3`).

Details for each: [docs/features.md](docs/features.md).

![The 3D ops floor](docs/assets/screenshot-3d-floor.jpg)

## Quickstart

Needs Node 24.15+ and one running engine (for example Ollama with a
model pulled).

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

</details>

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
- **External tools:** register stdio or HTTP MCP servers in the
  Workspaces sheet; their calls go through the same approval gate.

## Quality

```powershell
npm run check
```

Strict `tsc` over all workspaces plus Vitest in shuffled order
(reproduce a failing order with `VITEST_SEED=<seed>`). Tests fake
only the transport (real HTTP fake servers), never the unit under
test. CI runs the same gate on Windows and Ubuntu.

## Security

The server binds to loopback, checks Host/Origin/Fetch-Metadata on
every request and requires a token. Paths are resolved with
`realpath` inside the workspace, commands run without a shell, and
model-written code runs in a sandbox. See [SECURITY.md](SECURITY.md)
to report a vulnerability.

## License

[MIT](LICENSE). The 3D models and textures in
`packages/web/public/office/` were generated with Higgsfield for
this project.
