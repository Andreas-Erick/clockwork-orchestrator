import { describe, expect, it } from "vitest";
import { ToolCallAccumulator, parseArguments } from "../src/tool-calls.ts";

describe("ToolCallAccumulator", () => {
  it("assembles fragmented calls by index, in index order", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 1, id: "b", name: "fs.", arguments: '{"pa' });
    acc.add({ index: 0, id: "a", name: "shell", arguments: '{"argv":["npm"' });
    acc.add({ index: 1, name: "read", arguments: 'th":"x.ts"}' });
    acc.add({ index: 0, arguments: ',"test"]}' });
    expect(acc.finish()).toEqual([
      { id: "a", name: "shell", arguments: { argv: ["npm", "test"] } },
      { id: "b", name: "fs.read", arguments: { path: "x.ts" } },
    ]);
    expect(acc.size).toBe(0);
  });

  it("gives calls without an id a stable fallback id", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 3, name: "noop" });
    expect(acc.finish()).toEqual([{ id: "call_3", name: "noop", arguments: {} }]);
  });
});

describe("parseArguments", () => {
  it.each(["", "   "])("treats blank arguments %j as an empty object", (raw) => {
    expect(parseArguments("t", raw)).toEqual({});
  });

  it.each(["{", "[1,2]", "null", "42", '"str"'])("rejects %j", (raw) => {
    expect(() => parseArguments("t", raw)).toThrowError(/tool "t"/);
  });

  it("does not let __proto__ keys pollute Object.prototype", () => {
    const args = parseArguments("t", '{"__proto__":{"polluted":true}}');
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    expect(Object.keys(args)).toEqual(["__proto__"]);
  });
});
