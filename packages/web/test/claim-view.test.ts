import { describe, expect, it } from "vitest";
import { claimPill, claimSummary, documentPill, documentSummary } from "../src/lib/claim-view.ts";

const check = (over: object) => ({ total: 14, checked: 14, supported: 12, repaired: false, claims: [], ...over });

describe("statement check in the receipt", () => {
  it("says how many look supported, never that they are verified", () => {
    expect(claimPill(check({}))).toEqual({ label: "12 of 14 statements supported", ok: false });
    expect(claimPill(check({ total: 1, checked: 1, supported: 1 }))).toEqual({ label: "1 of 1 statement supported", ok: true });
    expect(claimSummary(check({ total: 16 }))).toContain("2 still look unsupported: check them yourself. 2 statements weren't checked.");
    expect(claimSummary(check({ supported: 14 }))).toMatch(/It can be wrong/);
    expect(claimSummary(check({ supported: 14 }))).not.toMatch(/verified|unsupported/i);
  });
});

describe("how the document was read", () => {
  it("names the parts left out and the notes that were cut", () => {
    const d = { name: "a.pdf", mode: "parts" as const, partsRead: 3, partsTotal: 9 };
    expect(documentPill({ name: "a.pdf", mode: "whole" })).toEqual({ label: "Read the whole document", ok: true });
    expect(documentPill(d)).toEqual({ label: "Read 3 of 9 parts", ok: true });
    expect(documentPill({ ...d, partsCut: 1 }).ok).toBe(false);
    expect(documentSummary({ ...d, partsCut: 1 })).toContain("The notes on 1 part hit their length limit");
    expect(documentPill({ ...d, partsRead: 0 }).label).toBe("Document not needed here");
  });
});
