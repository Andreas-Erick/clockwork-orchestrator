# ADR-0002: Built-in node:sqlite with hand-written SQL and forward-only migrations

Status: Accepted · Date: 2026-12-10

## Context

The app stores conversations, messages, tasks, tool calls, file
snapshots and a RAG index (FTS5 plus optional vectors). It is
single-user and local, and it must run unchanged under plain Node 24
and inside Electron's bundled Node.

## Options considered

1. **better-sqlite3.** Mature, but a native addon: it must be rebuilt
   for Electron's ABI, and npm 11 blocks install scripts by default.
2. **An ORM (Prisma, Drizzle, TypeORM).** Adds a schema DSL,
   generated code or a query engine binary for about ten tables.
3. **`node:sqlite` (`DatabaseSync`) with plain SQL.** Chosen.

## Decision

[`packages/server/src/store.ts`](../../packages/server/src/store.ts)
and [`task-store.ts`](../../packages/server/src/task-store.ts) use
prepared statements against `node:sqlite`. Schema changes are
numbered, forward-only migrations applied in a transaction and
recorded in `schema_migrations`. The database runs in WAL mode with a
busy timeout. Rows are parsed back through Zod schemas, so persisted
data is treated as untrusted input like any other boundary.

## Consequences

- Zero native dependencies and no ORM to learn; queries are visible
  where they are used.
- `node:sqlite` is still marked release-candidate in Node; an API
  change would need a small adapter.
- The synchronous API blocks the event loop for each statement, which
  is fine at this data size. Heavy work (sandboxed SQL from the model)
  runs in a separate process instead (ADR-0003).
