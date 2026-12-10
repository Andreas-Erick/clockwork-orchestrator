import { describe, expect, it } from "vitest";
import { gateShortcut, type GateKeyEvent } from "../src/lib/gate-keys.ts";

const key = (k: string, over: Partial<GateKeyEvent> = {}): GateKeyEvent => ({
  key: k,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  targetTag: "SECTION",
  targetEditable: false,
  ...over,
});

describe("approval gate shortcuts", () => {
  it("maps A / E / D (either case) to approve / edit / deny", () => {
    expect(gateShortcut(key("a"))).toBe("approve");
    expect(gateShortcut(key("E"))).toBe("edit");
    expect(gateShortcut(key("d"))).toBe("deny");
    expect(gateShortcut(key("x"))).toBeNull();
  });

  it("never fires while typing in a field or with a modifier held", () => {
    for (const tag of ["INPUT", "textarea", "SELECT"]) expect(gateShortcut(key("a", { targetTag: tag }))).toBeNull();
    expect(gateShortcut(key("a", { targetEditable: true }))).toBeNull();
    expect(gateShortcut(key("a", { ctrlKey: true }))).toBeNull();
    expect(gateShortcut(key("d", { metaKey: true }))).toBeNull();
    expect(gateShortcut(key("e", { altKey: true }))).toBeNull();
  });
});
