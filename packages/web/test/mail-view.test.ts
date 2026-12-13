import { describe, expect, it } from "vitest";
import type { MailLookup } from "@co/core";
import { mailLookupLine, mailPillLabel } from "../src/lib/mail-view.ts";

const search: MailLookup = { tool: "gmail_search", detail: "in:inbox", ok: true, durationMs: 120 };
const read: MailLookup = { tool: "gmail_read", detail: "msg00001", ok: true, durationMs: 80 };

describe("mail lookups in a chat receipt", () => {
  it("counts the emails read, or says it only searched", () => {
    expect(mailPillLabel([search])).toBe("Searched your Gmail");
    expect(mailPillLabel([search, search])).toBe("Searched your Gmail (2×)");
    expect(mailPillLabel([search, read, { ...read, detail: "msg00002" }])).toBe("Read 2 emails from Gmail");
    expect(mailPillLabel([search, read])).toBe("Read 1 email from Gmail");
  });

  it("says so when every lookup failed", () => {
    expect(mailPillLabel([{ ...search, ok: false }])).toBe("Couldn't open your Gmail");
    expect(mailLookupLine({ ...read, ok: false })).toBe("Opened email msg00001 (failed) · 80 ms");
    expect(mailLookupLine(search)).toBe('Searched "in:inbox" · 120 ms');
  });
});
