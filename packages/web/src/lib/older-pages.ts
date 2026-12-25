/** Lists show their newest items; older ones are read a page at a time when asked for. */
export interface Dated {
  readonly id: string;
  readonly updatedAt: string;
}

/**
 * Where the page after the newest one starts, or null when the newest page was the whole list. `hidden` counts items
 * left out of `items` on this screen. Items beyond the page (an old plan still waiting) don't move the start.
 */
export function firstCursor(items: readonly Dated[], pageSize: number, hidden = 0): string | null {
  if (items.length + hidden < pageSize) return null;
  const newestFirst = items.map((i) => i.updatedAt).sort().reverse();
  return newestFirst[Math.min(pageSize, newestFirst.length) - 1] ?? null;
}

/** The older items that the newest ones don't already show. */
export function withoutShown<T extends Dated>(older: readonly T[], shown: readonly Dated[]): T[] {
  const ids = new Set(shown.map((i) => i.id));
  return older.filter((i) => !ids.has(i.id));
}
