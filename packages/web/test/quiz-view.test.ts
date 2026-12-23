import { describe, expect, it } from "vitest";
import type { QuizDeck } from "@co/core";
import { deckLine, rememberedLine, sessionLine, shuffledChoices } from "../src/lib/quiz-view.ts";

const deck: QuizDeck = { id: "x", title: "t", until: null, createdAt: "", questions: 8, due: 0, nextDue: "2026-01-11" };

describe("choices", () => {
  it("keep every answer once and put the right one in every place equally often", () => {
    const item = { answer: "R", wrong: ["a", "b", "c"] };
    // Every outcome of the three random draws, so this counts exactly instead of sampling.
    const places = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 2; k++) {
      const draws = [i / 4, j / 3, k / 2];
      const out = shuffledChoices(item, () => draws.shift()! + 0.001);
      expect([...out].sort()).toEqual(["R", "a", "b", "c"]);
      places[out.indexOf("R")]!++;
    }
    expect(places).toEqual([6, 6, 6, 6]);
  });
});

describe("lines", () => {
  it("say what is next for a quiz", () => {
    expect(deckLine({ ...deck, due: 3 }, "2026-01-10")).toBe("8 questions · 3 to answer now");
    expect(deckLine(deck, "2026-01-10")).toBe("8 questions · next one tomorrow");
    expect(deckLine({ ...deck, nextDue: "2026-01-24" }, "2026-01-10")).toBe("8 questions · next one in 14 days");
    expect(deckLine({ ...deck, questions: 1, nextDue: null }, "2026-01-10")).toBe("1 question · finished");
  });
  it("give the week figure only once there is one", () => {
    const o = { decks: [], today: 0, later: 0 };
    expect(rememberedLine({ ...o, afterAWeek: { knew: 0, total: 0 } })).toBeNull();
    expect(rememberedLine({ ...o, afterAWeek: { knew: 3, total: 4 } })).toBe("After a week or more, you still knew 3 of 4.");
    expect(sessionLine(["knew", "missed", "knew"])).toBe("You knew 2, partly knew 0 and missed 1.");
  });
});
