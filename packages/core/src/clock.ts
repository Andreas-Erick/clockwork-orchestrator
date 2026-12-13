/**
 * The date, for prompts. A local model only knows its training data, so asked about "yesterday" it guesses a date
 * months away. Every prompt that can involve time states today's date; mail prompts also give exact Gmail ranges.
 * Date only (no time of day), so prompts stay byte-identical through the day and the engine's prompt cache holds.
 */

const DAY = { weekday: "long", day: "numeric", month: "long", year: "numeric" } as const;

const localMidnight = (d: Date, daysBack = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysBack);
const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

export function dateContext(now: Date, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): string {
  const today = now.toLocaleDateString("en-GB", { ...DAY, timeZone });
  return `Today is ${today} (time zone ${timeZone}). Use this date for "today", "yesterday", "this week" and the like; never guess the date from your training.`;
}

/**
 * Gmail search ranges in local time. Gmail reads after:/before: dates in Pacific time, but epoch seconds exactly,
 * so local days are given as seconds.
 */
export function gmailDayRanges(now: Date): string {
  const today = seconds(localMidnight(now));
  const yesterday = seconds(localMidnight(now, 1));
  const week = seconds(localMidnight(now, 6));
  return `Gmail date ranges in the user's local time: today is \`after:${today}\`, yesterday is \`after:${yesterday} before:${today}\`, the last 7 days is \`after:${week}\`. Use these exact values for dates; they are seconds since 1970.`;
}
