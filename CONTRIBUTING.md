# Contributing

Thanks for taking a look. The essentials:

1. Node 24.15+ (`.nvmrc`), then `npm install`.
2. Make your change with a test. Tests fake only the transport (real
   HTTP fake servers in `packages/providers/test/fake-server.ts` and
   `packages/server/test/harness.ts`), never the unit under test.
3. Run `npm run check` (strict typecheck + all tests). Tests run in a
   shuffled order; reproduce a failure with `VITEST_SEED=<seed>`.

Conventions:

- TypeScript runs directly on Node (type stripping): erasable syntax
  only, `.ts` import extensions, no `enum`.
- Parse every boundary payload with the Zod schemas in
  `packages/core`.
- New engine: one entry in `packages/providers/src/registry.ts` (plus
  a fixture in `test/contract.test.ts`). New tool: one entry in
  `packages/server/src/tools.ts`.
- Larger design changes: add an ADR in `docs/adr/`.
