import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    environment: "node",
    // A committed `.only` must fail CI instead of silently skipping the rest of the suite.
    allowOnly: !process.env["CI"],
    // Integration tests boot a real server and scripted engines; failures should report state, not a 5 s timeout.
    testTimeout: 15_000,
    // Random order catches hidden coupling; reproduce a failing order with VITEST_SEED=<seed printed in the run header>.
    sequence: { shuffle: true, ...(process.env["VITEST_SEED"] ? { seed: Number(process.env["VITEST_SEED"]) } : {}) },
  },
});
