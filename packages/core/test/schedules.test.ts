import { describe, expect, it } from "vitest";
import { CreateScheduleBody, describeSchedule, dueOccurrence, latestOccurrence, nextOccurrence } from "../src/schedules.ts";

// Local-time dates, so the tests hold in any time zone. 2026-12-14 is a Monday.
const mon = (h: number, m = 0) => new Date(2026, 11, 14, h, m);
const weekdays = { time: "08:00", days: [1, 2, 3, 4, 5] };
const base = { ...weekdays, enabled: true, lastRunAt: null, createdAt: new Date(2026, 11, 13, 20, 0).toISOString() };

describe("schedule occurrences", () => {
  it("finds the latest and next occurrence on the chosen days", () => {
    expect(latestOccurrence(weekdays, mon(7, 59))?.getDate()).toBe(11); // Friday the 11th
    expect(latestOccurrence(weekdays, mon(8, 0))).toEqual(mon(8, 0));
    expect(nextOccurrence(weekdays, mon(8, 0))).toEqual(new Date(2026, 11, 15, 8, 0));
    expect(nextOccurrence({ time: "08:00", days: [0] }, mon(9))).toEqual(new Date(2026, 11, 20, 8, 0));
  });

  it("is due once, after its time, and not for occurrences before the schedule existed", () => {
    expect(dueOccurrence(base, mon(7, 59))).toBeNull(); // Friday's was before the schedule was made
    expect(dueOccurrence(base, mon(8, 0))).toEqual(mon(8, 0));
    expect(dueOccurrence({ ...base, lastRunAt: mon(8, 0).toISOString() }, mon(8, 5))).toBeNull();
    expect(dueOccurrence({ ...base, enabled: false }, mon(8, 5))).toBeNull();
  });

  it("catches up on a missed run for 12 hours, then lets it go", () => {
    expect(dueOccurrence(base, mon(19, 59))).toEqual(mon(8, 0));
    expect(dueOccurrence(base, mon(20, 1))).toBeNull();
  });

  it("isn't silenced by a run recorded while the PC's clock was years ahead, but doesn't repeat one a small correction moved back", () => {
    expect(dueOccurrence({ ...base, lastRunAt: "2030-01-01T08:00:00.000Z" }, mon(9))).toEqual(mon(8, 0));
    expect(dueOccurrence({ ...base, lastRunAt: mon(8, 2).toISOString() }, mon(8, 0))).toBeNull();
  });

  it("describes the days in plain words and validates the time", () => {
    expect(describeSchedule(weekdays)).toBe("Weekdays at 08:00");
    expect(describeSchedule({ time: "18:30", days: [0, 1, 2, 3, 4, 5, 6] })).toBe("Every day at 18:30");
    expect(describeSchedule({ time: "07:05", days: [3, 1] })).toBe("Mon, Wed at 07:05");
    const body = { goal: "Triage my inbox", workspaceId: "00000000-0000-4000-8000-000000000000", provider: "ollama", model: "m" };
    expect(CreateScheduleBody.safeParse({ ...body, time: "8:00", days: [1] }).success).toBe(false);
    expect(CreateScheduleBody.safeParse({ ...body, time: "08:00", days: [] }).success).toBe(false);
    expect(CreateScheduleBody.parse({ ...body, time: "08:00", days: [5, 1, 1] }).days).toEqual([1, 5]);
  });
});
