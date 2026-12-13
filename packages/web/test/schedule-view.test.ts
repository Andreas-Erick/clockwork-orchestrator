import { describe, expect, it } from "vitest";
import { WEEK, nextRunLabel } from "../src/lib/schedule-view.ts";

describe("schedule labels", () => {
  const now = new Date(2026, 11, 14, 9, 0); // Monday
  it("says today, tomorrow, or the date of the next run", () => {
    expect(nextRunLabel(true, new Date(2026, 11, 14, 18, 30), now)).toBe("Next run today at 18:30");
    expect(nextRunLabel(true, new Date(2026, 11, 15, 8, 0), now)).toBe("Next run tomorrow at 08:00");
    expect(nextRunLabel(true, new Date(2026, 11, 18, 8, 5), now)).toBe("Next run Fri 18 Dec at 08:05");
  });

  it("says when it's paused or has no day", () => {
    expect(nextRunLabel(false, new Date(2026, 11, 15, 8, 0), now)).toBe("Paused");
    expect(nextRunLabel(true, null, now)).toBe("No day picked");
  });

  it("lists the week Monday first with getDay() numbers", () => {
    expect(WEEK.map((d) => d.day)).toEqual([1, 2, 3, 4, 5, 6, 0]);
  });
});
