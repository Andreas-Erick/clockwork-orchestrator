# ADR-0004: A human approval gate on every mutating tool call

Status: Accepted · Date: 2026-12-10

## Context

Delegated runs let a local model edit files and run commands. Local
models are capable but easily misled, including by instructions hidden
in the files they read. Users still want runs to be fast.

## Options considered

1. **Fully autonomous execution** with a post-hoc summary. Fast, but a
   single injected instruction can do damage before anyone sees it.
2. **Git-based rollback instead of gates.** Workspaces are often not
   git repositories, and rollback does not undo network side effects.
3. **Gate every mutation, preview it exactly, snapshot before it
   runs.** Chosen.

## Decision

Tools declare `mutating`, `ingestsUntrusted` and `egress` in
[`tools.ts`](../../packages/server/src/tools.ts). In
[`delegation.ts`](../../packages/server/src/delegation.ts) a mutating
call (every call in a *sensitive* workspace) waits in
`pending_approval` with its exact diff or argv until the user
approves, edits or denies it. Edited arguments are re-validated. Before
a file is changed, its exact bytes are snapshotted; if that snapshot
cannot be taken, the change is refused, so Revert can never delete a
file it failed to read. Plans that combine untrusted input with an
outbound tool are flagged before they start.

## Consequences

- Runs need attention: each change costs a keypress (`A`/`E`/`D`).
- Revert covers file edits only; side effects of `shell` commands are
  disclosed as not revertable.
- Read-only tools stay ungated for speed, so credential files are
  excluded from reads and indexing instead.
