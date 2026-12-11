import { describe, expect, it } from "vitest";
import { ToolCallAccumulator, parseArguments, parseArgumentsLenient, repairJsonArguments } from "../src/tool-calls.ts";

describe("ToolCallAccumulator", () => {
  it("assembles fragmented calls by index, in index order", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 1, id: "b", name: "fs.", arguments: '{"pa' });
    acc.add({ index: 0, id: "a", name: "shell", arguments: '{"argv":["npm"' });
    acc.add({ index: 1, name: "read", arguments: 'th":"x.ts"}' });
    acc.add({ index: 0, arguments: ',"test"]}' });
    expect(acc.finish()).toEqual([
      { ok: true, call: { id: "a", name: "shell", arguments: { argv: ["npm", "test"] } } },
      { ok: true, call: { id: "b", name: "fs.read", arguments: { path: "x.ts" } } },
    ]);
    expect(acc.size).toBe(0);
  });

  it("gives calls without an id a stable fallback id", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 3, name: "noop" });
    expect(acc.finish()).toEqual([{ ok: true, call: { id: "call_3", name: "noop", arguments: {} } }]);
  });

  it("reports an unrepairable call as invalid instead of throwing, keeping the valid ones", () => {
    const acc = new ToolCallAccumulator();
    acc.add({ index: 0, id: "a", name: "fs_read", arguments: '{"path": "a.ts"' });
    acc.add({ index: 1, id: "b", name: "fs_read", arguments: '{"path": a.ts}' });
    expect(acc.finish()).toEqual([
      { ok: true, call: { id: "a", name: "fs_read", arguments: { path: "a.ts" } } },
      { ok: false, invalid: { id: "b", name: "fs_read", raw: '{"path": a.ts}', error: expect.stringMatching(/^arguments were not valid JSON \(/) } },
    ]);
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

describe("repairJsonArguments", () => {
  it("leaves valid JSON byte-identical", () => {
    const raw = '{"a":[1,2],"b":"x, }"}';
    expect(repairJsonArguments(raw)).toBe(raw);
  });

  it("strips a code fence, trailing commas and closes one missing brace", () => {
    expect(JSON.parse(repairJsonArguments('```json\n{"a": [1, 2,], "b": {"c": 1,},}\n```'))).toEqual({ a: [1, 2], b: { c: 1 } });
    expect(JSON.parse(repairJsonArguments('{"path": "x", "n": {"k": 1}'))).toEqual({ path: "x", n: { k: 1 } });
  });

  it("keeps commas and braces that sit inside strings", () => {
    expect(JSON.parse(repairJsonArguments('{"s": "a,}", "t": "{",}'))).toEqual({ s: "a,}", t: "{" });
  });

  it("does not guess when two braces are missing or the string is unterminated", () => {
    expect(parseArgumentsLenient('{"a": {"b": {"c": 1').ok).toBe(false);
    expect(parseArgumentsLenient('{"a": "open').ok).toBe(false);
  });

  it("rejects repaired values that are not objects", () => {
    expect(parseArgumentsLenient("[1,2,]")).toEqual({ ok: false, error: "arguments must be a JSON object" });
  });
});
