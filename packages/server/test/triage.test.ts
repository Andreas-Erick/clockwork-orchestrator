import { describe, expect, it } from "vitest";
import { describeLabelChange, labelChangeKey } from "@co/core";
import { openStore } from "../src/store.ts";
import { createTriageService, measureTriage, senderOf, wordCounts } from "../src/triage.ts";
import { trainWordModel } from "../src/word-model.ts";
import { onCleanup } from "./harness.ts";

function service() {
  const store = openStore(":memory:");
  onCleanup(() => store.close());
  let t = 0;
  return { store, triage: createTriageService(store.database, () => new Date(1_760_000_000_000 + t++ * 1000)) };
}
const email = (id: string, from: string, subject = "Hello", snippet = "") => ({ id, threadId: `t-${id}`, from, subject, snippet });
const WORK = { add: ["Work"], remove: [] };
const ARCHIVE = { add: [], remove: ["INBOX"] };

describe("what a label change is called", () => {
  it("is the same key whatever the order, and reads in plain words", () => {
    expect(labelChangeKey({ add: ["b", "A", "b"], remove: ["INBOX"] })).toBe("+A · +b · -INBOX");
    expect(describeLabelChange("+Work · -INBOX · -UNREAD")).toBe("add Work, archive, mark as read");
    expect(describeLabelChange("")).toBe("leave as it is");
  });
});

describe("memory of a sender", () => {
  it("speaks up only after two decisions that agree, and goes quiet when they stop agreeing", () => {
    const { triage } = service();
    const next = email("z", "Ana Ortiz <ANA@uni.edu>");
    triage.record("Me@x.com", email("a", "ana@uni.edu"), ARCHIVE, WORK);
    expect(triage.usual("me@x.com", next)).toBeNull();
    triage.record("me@x.com", email("b", "Ana <ana@uni.edu>"), ARCHIVE, WORK);
    expect(triage.usual("me@x.com", next)).toEqual({ id: "z", change: "+Work", basis: "sender", times: 2 });
    expect(triage.usual("other@x.com", next)).toBeNull(); // each mailbox has its own labels
    triage.record("me@x.com", email("c", "ana@uni.edu"), WORK, ARCHIVE);
    expect(triage.usual("me@x.com", next)).toBeNull();
  });

  it("counts an email once, keeping the last decision, and never stores its text", () => {
    const { store, triage } = service();
    triage.record("me@x.com", email("a", "ana@uni.edu", "Kidney results", "they look fine, fine"), WORK, ARCHIVE);
    triage.record("me@x.com", email("a", "ana@uni.edu", "Kidney results", "they look fine, fine"), WORK, WORK);
    expect(triage.list()).toMatchObject({ total: 1, entries: [{ sender: "ana@uni.edu", chosen: "+Work" }], accuracy: null });
    const row = JSON.stringify(store.database.prepare("SELECT * FROM triage_labels").all());
    expect(row).not.toContain("Kidney results");
    expect(row).not.toContain("they look fine");
  });

  it("is deleted one by one, with an account, or all at once", () => {
    const { triage } = service();
    for (const [i, account] of ["a@x.com", "a@x.com", "b@x.com"].entries()) triage.record(account, email(`m${i}`, "s@y.com"), WORK, WORK);
    expect(triage.remove(triage.list().entries[0]!.id)).toBe(true);
    expect(triage.remove("00000000-0000-4000-8000-000000000000")).toBe(false);
    triage.removeAccount("A@x.com");
    expect(triage.list().total).toBe(0);
    triage.record("b@x.com", email("n", "s@y.com"), WORK, WORK);
    triage.removeAll();
    expect(triage.list().total).toBe(0);
  });

  it("reads addresses and words, also from odd headers", () => {
    expect(senderOf('"Doe, Jane" <Jane.Doe@Example.com>')).toBe("jane.doe@example.com");
    expect(senderOf("no address")).toBe("");
    expect(wordCounts({ from: "s@y.com", subject: "Rechnung März, constructor", snippet: "Rechnung 42" })).toMatchObject({ rechnung: 2, märz: 1, constructor: 1, "from:s@y.com": 1, "at:y.com": 1 });
  });
});

/** Many one-off senders whose words give the label away, or don't. */
const decisions = (n: number, informative: boolean) =>
  Array.from({ length: n }, (_, i) => {
    const invoice = i % 2 === 0;
    const e = email(`m${i}`, `s${i}@site${i}.com`, informative ? (invoice ? "Invoice attached" : "Meeting tomorrow") : "Hello there", `note ${"abcdefghi"[i % 9]!.repeat(4)}`);
    return { thread_id: e.threadId, account: "me@x.com", sender: senderOf(e.from), words: wordCounts(e), proposed: "", chosen: invoice ? "-INBOX" : "+Work" };
  });

describe("the word model", () => {
  it("learns which words go with which label", () => {
    const m = trainWordModel(decisions(60, true).map((d) => ({ words: d.words, label: d.chosen })));
    expect(m.predict({ invoice: 1, attached: 1 })).toMatchObject({ label: "-INBOX" });
    expect(m.predict({ meeting: 1, tomorrow: 1 }).label).toBe("+Work");
    expect(m.predict({ meeting: 1 }).probability).toBeGreaterThan(0.6);
  });

  it("isn't tried on too few decisions, and is used only when clearly better than the sender", () => {
    expect(measureTriage(decisions(199, true))).toBeNull();
    expect(measureTriage(decisions(240, true))).toMatchObject({ tested: 48, words: 1, proposals: 0, wordsUsed: true, wordsWronglyArchived: 0 });
    expect(measureTriage(decisions(240, false))).toMatchObject({ wordsUsed: false });
  });

  it("never learns from a conversation it is tested on", () => {
    // Every email belongs to one of two threads, and both reach into the newest part, so nothing is left to learn from.
    expect(measureTriage(decisions(240, true).map((d, i) => ({ ...d, thread_id: `t${i % 2}` })))).toBeNull();
  });

  it("suggests for a new sender once it has earned it", () => {
    const { triage } = service();
    for (let i = 0; i < 240; i++) triage.record("me@x.com", email(`m${i}`, `s${i}@site${i}.com`, i % 2 ? "Meeting tomorrow" : "Invoice attached"), WORK, i % 2 ? WORK : ARCHIVE);
    expect(triage.usual("me@x.com", email("z", "new@nowhere.com", "Invoice attached"))).toMatchObject({ change: "-INBOX", basis: "words", times: 0 });
    expect(triage.list().accuracy?.wordsUsed).toBe(true);
  });
});
