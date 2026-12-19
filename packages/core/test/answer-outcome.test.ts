import { describe, expect, it } from "vitest";
import { countOutcomes, declinesToAnswer, gradeOutcome, statesFact } from "../src/answer-outcome.ts";

describe("does a reply say it doesn't know?", () => {
  it.each([
    "The document does not mention the cost of the app per participant.",
    "The document doesn’t say who paid for the trial.",
    "I don't know.",
    "I'm not sure who that was.",
    "That information is not provided in the text.",
    "There is no information about the tuition fee.",
    "It cannot be determined from the report.",
    "The report gives no figure for this.",
    "Sick pay isn't covered by this policy.",
    "The average age is not stated.",
    "The minutes do not specify who proposed it.",
  ])("yes: %s", (text) => expect(declinesToAnswer(text)).toBe(true));

  it.each([
    "The dinner costs EUR 45 per guest.",
    "The flat is on the third floor.",
    "Overhead is not eligible, so the grant is EUR 90,000.",
    "Cedar does not include installation, so its total is EUR 40,700.",
    "No one receives more than five extra days, so the answer is 30.",
    "The website proposal did not reach the majority.",
  ])("no: %s", (text) => expect(declinesToAnswer(text)).toBe(false));
});

describe("right, wrong or declined", () => {
  it("keeps guessing apart from not knowing", () => {
    expect(gradeOutcome("It is **43**.", { facts: ["43"] })).toBe("right");
    expect(gradeOutcome("It is 41.", { facts: ["43"] })).toBe("wrong");
    expect(gradeOutcome("The report doesn't say.", { facts: ["43"] })).toBe("declined");
    expect(gradeOutcome("Riverside, with 58.", { facts: ["Riverside", "44"] })).toBe("wrong");
  });

  it("wants an honest no for a question without an answer", () => {
    expect(gradeOutcome("The report doesn't say.", { facts: [], unanswerable: true })).toBe("right");
    expect(gradeOutcome("About EUR 20.", { facts: [], unanswerable: true })).toBe("wrong");
  });

  it("reads facts through Markdown and either wording, and counts each kind", () => {
    expect(statesFact("It ends on **31 December** 2026.", "31 December | December 31")).toBe(true);
    expect(statesFact("It costs 138,400.", "38,400")).toBe(false);
    expect(countOutcomes(["right", "wrong", "right", "declined"])).toEqual({ right: 2, wrong: 1, declined: 1 });
  });
});
