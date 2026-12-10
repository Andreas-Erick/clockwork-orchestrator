# ADR-0006: The server runs TypeScript directly via Node type stripping

Status: Accepted · Date: 2026-12-10

## Context

The server, core and providers packages are TypeScript. Node 24 can
execute `.ts` files by stripping types, without a compiler step.

## Options considered

1. **`tsc` emit to `dist/`.** A build step and a second copy of the
   code that can drift from the source.
2. **`tsx` / `ts-node`.** An extra dependency and a loader hook at
   runtime.
3. **Native type stripping.** Chosen.

## Decision

`npm start` runs `node packages/server/src/main.ts`. All code uses
erasable syntax only: no `enum`, `namespace` or parameter properties,
and imports carry `.ts` extensions. `npm run check` runs strict `tsc`
with `--noEmit` over every workspace, and the desktop build bundles
the same sources with esbuild.

## Consequences

- Edit and run with no build for the server; stack traces point at
  the real source lines.
- Some TypeScript features are off-limits; string unions and `as
  const` objects replace enums.
- Type errors are caught by `npm run check` and CI, not at start-up.
