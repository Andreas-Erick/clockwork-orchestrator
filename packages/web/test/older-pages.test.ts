import { describe, expect, it } from "vitest";
import { firstCursor, withoutShown } from "../src/lib/older-pages.ts";

const at = (day: number) => ({ id: `d${day}`, updatedAt: `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z` });

describe("where the older items start", () => {
  it("is nowhere when everything is shown already", () => {
    expect(firstCursor([at(3), at(2)], 3)).toBeNull();
    expect(firstCursor([], 3, 3)).toBeNull();
  });

  it("is the last item of the newest page, whatever the order, and not an old plan that was added to it", () => {
    expect(firstCursor([at(1), at(9), at(8), at(7)], 3)).toBe(at(7).updatedAt);
  });

  it("counts chats just deleted, which the screen leaves out", () => {
    expect(firstCursor([at(9), at(8)], 3, 1)).toBe(at(8).updatedAt);
  });
});

it("an item shown among the newest isn't listed twice", () => {
  expect(withoutShown([at(5), at(4)], [at(9), at(5)])).toEqual([at(4)]);
});
