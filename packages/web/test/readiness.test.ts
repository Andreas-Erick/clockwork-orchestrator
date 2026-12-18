import { describe, expect, it } from "vitest";
import { readiness, type ComposerState } from "../src/lib/readiness.ts";

const base: ComposerState = { mode: "chat", writingMode: "normal", hasAttachment: false, groundInFolder: false, folders: 0, webResearch: false, draft: "" };

describe("composer readiness line", () => {
  it("stays quiet when nothing is missing", () => {
    expect(readiness(base)).toBeNull();
    expect(readiness({ ...base, writingMode: "academic_ieee", hasAttachment: true })).toBeNull();
    expect(readiness({ ...base, writingMode: "academic_ieee", groundInFolder: true, folders: 1 })).toBeNull();
    expect(readiness({ ...base, mode: "delegate", folders: 2 })).toBeNull();
  });

  it("asks academic mode for a source, offering a folder only when one exists", () => {
    expect(readiness({ ...base, writingMode: "academic_ieee" })).toEqual({ message: "Academic style cites only sources you give it.", actions: ["attach"] });
    expect(readiness({ ...base, writingMode: "academic_ieee", folders: 1 })?.actions).toEqual(["attach", "use-folder"]);
    // a folder exists but grounding is off: still not ready
    expect(readiness({ ...base, writingMode: "academic_ieee", folders: 1, groundInFolder: false })).not.toBeNull();
  });

  it("offers a notes folder for tasks when there is none, worded for what the task is about", () => {
    expect(readiness({ ...base, mode: "delegate" })).toEqual({ message: "Tasks keep their notes and results in a folder.", actions: ["notes-folder"] });
    expect(readiness({ ...base, mode: "delegate", draft: "Sort my inbox and draft replies" })?.message).toBe("Email tasks keep their notes and results in a folder.");
    expect(readiness({ ...base, mode: "delegate", webResearch: true, draft: "email" })?.message).toBe("Research tasks keep their notes and results in a folder.");
  });
});

describe("readiness while a file is being read (code-breaker CB-B2)", () => {
  it("offers no second attach while a document is still being read", () => {
    expect(readiness({ ...base, writingMode: "academic_ieee", reading: true })).toBeNull();
    expect(readiness({ ...base, writingMode: "academic_ieee", reading: false })?.actions).toEqual(["attach"]);
  });
});

describe("a larger model for documents", () => {
  it("is offered only when a document is attached and a larger model is installed", () => {
    expect(readiness({ ...base, hasAttachment: true, largerModel: "big:27b" })?.actions).toEqual(["use-larger-model"]);
    expect(readiness({ ...base, hasAttachment: true, largerModel: null })).toBeNull();
    expect(readiness({ ...base, largerModel: "big:27b" })).toBeNull();
  });
});
