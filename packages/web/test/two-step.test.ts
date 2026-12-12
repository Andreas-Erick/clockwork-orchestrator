import { describe, expect, it } from "vitest";
import { CONFIRM_DELAY_MS, canConfirm } from "../src/lib/two-step.ts";

describe("two-step confirm", () => {
  it("ignores the second click of a double-click", () => {
    expect(canConfirm(1_000, 1_000)).toBe(false);
    expect(canConfirm(1_000, 1_120)).toBe(false);
    expect(canConfirm(1_000, 1_000 + CONFIRM_DELAY_MS - 1)).toBe(false);
  });

  it("accepts a deliberate second click", () => {
    expect(canConfirm(1_000, 1_000 + CONFIRM_DELAY_MS)).toBe(true);
    expect(canConfirm(1_000, 3_500)).toBe(true);
  });
});
