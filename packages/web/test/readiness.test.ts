import { describe, expect, it } from "vitest";
import { folderSearch, readiness, type ComposerState } from "../src/lib/readiness.ts";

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

describe("a folder chat can't search yet", () => {
  const on = { ...base, groundInFolder: true, folders: 1 };

  it("says so before the question is asked, with the fix as a button", () => {
    const line = readiness({ ...on, folder: { name: "Thesis", search: "unprepared" } });
    expect(line?.message).toBe("Thesis isn't ready to search yet, so answers won't use its files.");
    expect(line?.actions).toEqual(["prepare-folder"]);
  });

  it("comes before the academic hint, which would otherwise call the folder a usable source", () => {
    expect(readiness({ ...on, writingMode: "academic_ieee", folder: { name: "Thesis", search: "unprepared" } })?.actions).toEqual(["prepare-folder"]);
  });

  it("offers no button while preparing, or for a sensitive folder, which is never searchable", () => {
    expect(readiness({ ...on, folder: { name: "Thesis", search: "preparing" } })?.actions).toEqual([]);
    expect(readiness({ ...on, folder: { name: "Taxes", search: "sensitive" } })).toEqual({ message: "Taxes is marked sensitive, so chat can't search it. Answers won't use its files.", actions: [] });
  });

  it("stays quiet when the folder is ready, not in use, or the message is a task", () => {
    expect(readiness({ ...on, folder: { name: "Thesis", search: "ready" } })).toBeNull();
    expect(readiness({ ...on, groundInFolder: false, folder: { name: "Thesis", search: "unprepared" } })).toBeNull();
    expect(readiness({ ...on, mode: "delegate", folder: { name: "Thesis", search: "unprepared" } })).toBeNull();
  });

  it("reads the state from the folder: no passages means not ready", () => {
    const w = { id: "a", sensitive: false };
    expect(folderSearch(w, null)).toBe("unprepared");
    expect(folderSearch({ ...w, indexedChunks: 0 }, null)).toBe("unprepared");
    expect(folderSearch({ ...w, indexedChunks: 12 }, null)).toBe("ready");
    expect(folderSearch(w, "a")).toBe("preparing");
    expect(folderSearch(w, "b")).toBe("unprepared");
    expect(folderSearch({ ...w, sensitive: true, indexedChunks: 12 }, "a")).toBe("sensitive");
  });
});

describe("a larger model for documents", () => {
  it("is offered only when a document is attached and a larger model is installed", () => {
    expect(readiness({ ...base, hasAttachment: true, largerModel: "big:27b" })?.actions).toEqual(["use-larger-model"]);
    expect(readiness({ ...base, hasAttachment: true, largerModel: null })).toBeNull();
    expect(readiness({ ...base, largerModel: "big:27b" })).toBeNull();
  });
});
