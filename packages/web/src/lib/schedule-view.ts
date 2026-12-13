/** Day buttons, Monday first, with Date.getDay() numbers (0 = Sunday). */
export const WEEK = [
  { day: 1, short: "Mo", name: "Monday" },
  { day: 2, short: "Tu", name: "Tuesday" },
  { day: 3, short: "We", name: "Wednesday" },
  { day: 4, short: "Th", name: "Thursday" },
  { day: 5, short: "Fr", name: "Friday" },
  { day: 6, short: "Sa", name: "Saturday" },
  { day: 0, short: "Su", name: "Sunday" },
] as const;

export const DAY_PRESETS: readonly { readonly label: string; readonly days: readonly number[] }[] = [
  { label: "Weekdays", days: [1, 2, 3, 4, 5] },
  { label: "Every day", days: [0, 1, 2, 3, 4, 5, 6] },
];

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

/** "Next run today at 08:00", "Next run tomorrow at 08:00", "Next run Fri 19 Dec at 08:00", or "Paused". */
export function nextRunLabel(enabled: boolean, next: Date | null, now: Date): string {
  if (!enabled) return "Paused";
  if (!next) return "No day picked";
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const day = sameDay(next, now)
    ? "today"
    : sameDay(next, tomorrow)
      ? "tomorrow"
      : next.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `Next run ${day} at ${hhmm(next)}`;
}
