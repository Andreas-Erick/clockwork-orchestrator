import { describe, expect, it } from "vitest";
import { addDays, Day, daysBetween, localDay, nextReview, type QuizMark } from "../src/quiz.ts";

describe("days", () => {
  it("count over months, leap days and clock changes", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-28", 2)).toBe("2026-03-30");
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
  it("must exist", () => {
    expect(Day.safeParse("2026-02-30").success).toBe(false);
    expect(Day.safeParse("2026-13-01").success).toBe(false);
    expect(Day.safeParse("2028-02-29").success).toBe(true);
  });
});

describe("when a question comes back", () => {
  const run = (marks: QuizMark[], until: string | null = null) => {
    let day = "2026-01-01";
    let stage = 0;
    const gaps: (number | null)[] = [];
    for (const m of marks) {
      const next = nextReview(stage, m, day, until);
      gaps.push(next.dueOn === null ? null : daysBetween(day, next.dueOn));
      stage = next.stage;
      if (next.dueOn === null) break;
      day = next.dueOn;
    }
    return gaps;
  };
  it("waits longer after each right answer, up to a limit", () => {
    expect(run(Array.from({ length: 9 }, () => "knew"))).toEqual([1, 3, 7, 14, 30, 60, 120, 120, 120]);
  });
  it("starts over tomorrow after a miss, and keeps the gap after a partly right answer", () => {
    expect(run(["knew", "knew", "knew", "partly", "missed", "knew"])).toEqual([1, 3, 7, 7, 1, 1]);
    expect(run(["partly", "missed"])).toEqual([1, 1]);
  });
  it("never plans past the day it is needed, and ends on that day", () => {
    expect(run(["knew", "knew", "knew", "knew"], "2026-01-07")).toEqual([1, 3, 2, null]);
    expect(nextReview(3, "missed", "2026-02-01", "2026-01-07").dueOn).toBeNull();
  });
});
