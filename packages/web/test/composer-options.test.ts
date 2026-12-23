import { describe, expect, it } from "vitest";
import { activeOptions, suggestion, textToEdit, type OptionState, type SuggestState } from "../src/lib/composer-options.ts";

const plain: OptionState = { mode: "chat", effort: "auto", groundInFolder: false, folderName: "Thesis", writingMode: "normal", webResearch: false, skillName: null };
const typing: SuggestState = { mode: "chat", draft: "", hasAttachment: false, folders: 1, groundInFolder: false, writingMode: "normal", gmailConnected: true };
const kind = (draft: string, more: Partial<SuggestState> = {}) => suggestion({ ...typing, draft, ...more })?.kind ?? null;

describe("tags for what is switched on", () => {
  it("shows none for a plain message, even with web research ticked for tasks", () => {
    expect(activeOptions(plain)).toEqual([]);
    expect(activeOptions({ ...plain, webResearch: true })).toEqual([]);
  });

  it("shows every chat option that differs from the default", () => {
    expect(activeOptions({ ...plain, effort: "deep", groundInFolder: true, writingMode: "academic_ieee" }).map((o) => o.label)).toEqual(["Deep thinking", "Using Thesis", "Academic, citations [1]"]);
    expect(activeOptions({ ...plain, groundInFolder: true, folderName: null })).toEqual([]);
    expect(activeOptions({ ...plain, skillName: "House style" })).toEqual([{ id: "skill", label: "Skill: House style" }]);
    expect(activeOptions({ ...plain, mode: "delegate", skillName: "House style" }).map((o) => o.id)).toEqual(["task"]);
  });

  it("names the folder a task works in, and leaves out the chat options", () => {
    expect(activeOptions({ ...plain, mode: "delegate", effort: "deep", webResearch: true }).map((o) => o.label)).toEqual(["Task in Thesis", "Web research"]);
    expect(activeOptions({ ...plain, mode: "delegate", folderName: null }).map((o) => o.label)).toEqual(["Task"]);
  });
});

describe("suggesting the right place", () => {
  it.each([
    ["Sort my inbox", "task"],
    ["Go through my unread email from the last 3 days and draft short replies", "task"],
    ["Can you rename the files in Downloads by date?", "task"],
    ["Write a summary into the project", "task"],
    ["Sort my inbox every weekday at 8", "schedule"],
    ["Every morning, check my unread mail", "schedule"],
    ["Find me recent papers on solid-state batteries", "research"],
    ["Write a literature review about sleep and memory", "research"],
    ["Proofread this: Their going home.", "edit"],
    ["Fix the grammar", "edit"],
    ["Write a paragraph about transformers, citing the attached papers", "academic"],
    ["What do my notes say about the lease?", "folder"],
  ])("%s → %s", (draft, expected) => expect(kind(draft)).toBe(expected));

  it.each([
    "",
    "Hi! What can you help me with?",
    "How do I sort my inbox in Gmail?",
    "What does research say about coffee?",
    "Draft a reply to this email: Hi, are you free on Friday?",
    "Write a function that sorts a list of files by date",
    "Write a poem about every day of the week",
    "Explain how to organise a wedding",
  ])("leaves plain chat alone: %s", (draft) => expect(kind(draft)).toBeNull());

  it("reads the request, not the text pasted below it", () => {
    expect(kind("Summarise this for me\nPlease sort my inbox every morning and proofread the draft.")).toBeNull();
  });

  it("offers Gmail first when an email task has no mailbox to work on", () => {
    expect(kind("Sort my inbox every morning", { gmailConnected: false })).toBe("connect-gmail");
    expect(kind("Sort my notes folder", { gmailConnected: false })).toBe("task");
  });

  it("keeps to the attached document, and offers nothing already switched on", () => {
    expect(kind("Find studies it cites", { hasAttachment: true })).toBeNull();
    expect(kind("What do my notes say?", { groundInFolder: true })).toBeNull();
    expect(kind("What do my notes say?", { folders: 0 })).toBeNull();
    expect(kind("Summarise with citations", { writingMode: "academic_ieee" })).toBeNull();
    expect(kind("Sort my inbox", { mode: "delegate" })).toBeNull();
  });
});

describe("text to edit", () => {
  it("is what follows the instruction", () => {
    expect(textToEdit("Proofread this:\nTheir going: home.")).toBe("Their going: home.");
    expect(textToEdit("Proofread this: Their going home.")).toBe("Their going home.");
    expect(textToEdit("Fix the grammar")).toBe("");
  });
});
