import { describe, expect, it } from "vitest";
import { dateContext, gmailDayRanges } from "../src/clock.ts";

describe("date line for prompts", () => {
  it("names today's date in the given time zone, without the time of day", () => {
    const now = new Date(Date.UTC(2026, 11, 13, 23, 30));
    expect(dateContext(now, "UTC")).toMatch(/^Today is Sunday, 13 December 2026 \(time zone UTC\)\./);
    // Half past midnight in Berlin is already the 14th.
    expect(dateContext(now, "Europe/Berlin")).toContain("Monday, 14 December 2026");
  });

  it("gives Gmail ranges from local midnight, in seconds", () => {
    const now = new Date(2026, 11, 13, 15, 45);
    const s = (d: Date) => Math.floor(d.getTime() / 1000);
    const today = s(new Date(2026, 11, 13));
    const yesterday = s(new Date(2026, 11, 12));
    const ranges = gmailDayRanges(now);
    expect(ranges).toContain(`today is \`after:${today}\``);
    expect(ranges).toContain(`yesterday is \`after:${yesterday} before:${today}\``);
    expect(ranges).toContain(`the last 7 days is \`after:${s(new Date(2026, 11, 7))}\``);
  });
});
