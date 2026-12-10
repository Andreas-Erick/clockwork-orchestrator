# ADR-0003: Model-written code runs in a permission-locked child process

Status: Accepted · Date: 2026-12-10

## Context

`compute_js` and `compute_sql` let the model calculate instead of
guessing, and they run without an approval prompt so chat stays
fluid. The code is model-authored, and the model can be steered by
prompt injection in files it reads, so it must be treated as hostile.

## Options considered

1. **`node:vm` in a worker thread.** Same process, so not a security
   boundary. An earlier version did this and was escapable through
   host-realm constructors (`Object.constructor("return process")()`).
2. **Python or a Docker sandbox.** Not available on the target
   machines, and Docker is a heavy dependency for a desktop app.
3. **A short-lived child process under Node's permission model.**
   Chosen.

## Decision

[`packages/server/src/pal.ts`](../../packages/server/src/pal.ts)
spawns the server's own binary (Electron runs it with
`ELECTRON_RUN_AS_NODE`) with `--permission` and no grants,
`--max-old-space-size=64` and
`--disallow-code-generation-from-strings`, an empty environment and
`shell: false`. Inside it:

- JavaScript runs in a fresh V8 context (`DONT_CONTEXTIFY`) with no
  host objects, so constructor escapes reach nothing.
- Every outbound network entry point is replaced before any job runs,
  because Node 24's permission model does not cover sockets.
- SQLite runs with an action allowlist (`setAuthorizer`) that denies
  `ATTACH` (which also covers `VACUUM INTO`), `PRAGMA`, triggers and
  extensions.
- The parent kills the process on a wall-clock deadline, so runaway
  code never blocks the server.

## Consequences

- About 50 ms of process start-up per call.
- Network isolation depends on the lockdown preamble until Node ships
  socket permissions; a test simulates code that escaped the context
  and asserts it still has no network.
