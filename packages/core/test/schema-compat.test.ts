import { describe, expect, it } from "vitest";
import { z } from "zod";
import { Plan, SubtaskReport, flattenForGrammar, lintSchemaFor, schemaForDialect } from "../src/index.ts";

const toSchema = (s: z.ZodType) => {
  const json = z.toJSONSchema(s) as Record<string, unknown>;
  delete json["$schema"];
  return json;
};

describe("lintSchemaFor", () => {
  it("reports nothing for dialects that compile full JSON Schema", () => {
    expect(lintSchemaFor("ollama", toSchema(Plan))).toEqual([]);
    expect(lintSchemaFor("xgrammar", toSchema(Plan))).toEqual([]);
  });

  it("flags the long bounded strings in the real planner and report schemas for llama.cpp", () => {
    const rules = (s: z.ZodType) => lintSchemaFor("llamacpp-gbnf", toSchema(s)).map((i) => `${i.rule}@${i.path}`);
    expect(rules(Plan)).toContain("long_repetition@#/properties/reasoning");
    expect(rules(SubtaskReport)).toContain("long_repetition@#/properties/summary");
  });

  it("flags properties next to a union, unanchored patterns and float bounds", () => {
    const issues = lintSchemaFor("llamacpp-gbnf", {
      type: "object",
      properties: {
        a: { type: "object", properties: { x: { type: "string" } }, anyOf: [{ required: ["x"] }] },
        b: { type: "string", pattern: "abc" },
        c: { type: "number", minimum: 0.5 },
        d: { type: "string", pattern: "^abc$" },
        e: { type: "integer", minimum: 1 },
      },
    }).map((i) => i.rule);
    expect(issues.sort()).toEqual(["float_bounds", "properties_with_union", "unanchored_pattern"]);
  });
});

describe("flattenForGrammar", () => {
  it("leaves no llama.cpp lint issues in the planner and report schemas", () => {
    expect(lintSchemaFor("llamacpp-gbnf", flattenForGrammar(toSchema(Plan)))).toEqual([]);
    expect(lintSchemaFor("llamacpp-gbnf", flattenForGrammar(toSchema(SubtaskReport)))).toEqual([]);
  });

  it("keeps a plain discriminated union as an alternation, since GBNF can express it", () => {
    const flat = flattenForGrammar(toSchema(Plan)) as { properties: { subtasks: { items: { properties: { check: Record<string, unknown> } } } } };
    expect(Array.isArray(flat.properties.subtasks.items.properties.check["oneOf"])).toBe(true);
  });

  it("merges a discriminated union that sits next to properties", () => {
    const flat = flattenForGrammar({
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      oneOf: [
        { type: "object", properties: { kind: { const: "a" }, x: { type: "string" } } },
        { type: "object", properties: { kind: { const: "b" }, y: { type: "integer" } } },
      ],
    });
    expect(flat).toEqual({
      type: "object",
      properties: { id: { type: "string" }, kind: { type: "string", enum: ["a", "b"] }, x: { type: "string" }, y: { type: "integer" } },
      required: ["id", "kind"],
    });
  });

  it("keeps short bounds and anchored patterns, and does not mutate the input", () => {
    const input = { type: "string", maxLength: 64, pattern: "^a+$" };
    const copy = structuredClone(input);
    expect(flattenForGrammar(input)).toEqual(input);
    expect(input).toEqual(copy);
  });

  it("still describes values the Zod schema accepts", () => {
    const flat = flattenForGrammar(toSchema(Plan));
    expect(flat["required"]).toEqual(["reasoning", "subtasks"]);
  });
});

describe("schemaForDialect", () => {
  it("flattens only for llama.cpp", () => {
    const schema = toSchema(SubtaskReport);
    expect(schemaForDialect("ollama", schema)).toBe(schema);
    expect(schemaForDialect(undefined, schema)).toBe(schema);
    expect(schemaForDialect("llamacpp-gbnf", schema)).not.toEqual(schema);
  });
});
