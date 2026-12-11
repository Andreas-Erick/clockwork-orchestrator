import type { Capabilities } from "./schemas.ts";

/**
 * Backend-aware JSON Schema compiler for constrained decoding (docs/research/flagship-research.md 2.3).
 *
 * llama.cpp turns a JSON Schema into a GBNF grammar and silently skips what it cannot express
 * (grammars/README.md): `properties` mixed with `anyOf`/`oneOf`, nested `$ref`, `minimum`/`maximum` on
 * non-integers, unanchored `pattern`, and long bounded repetitions (`x? x? …`), which compile into very slow
 * grammars. A skipped construct leaves that part of the reply unconstrained without any error. So schemas are
 * linted per dialect and, for llama.cpp, flattened into a shape its converter handles. The Zod parse after the
 * call stays the authority: flattening only loosens the grammar, never the validation.
 */
export type GrammarDialect = NonNullable<Capabilities["grammarDialect"]>;

export interface SchemaLintIssue {
  readonly path: string;
  readonly rule: "properties_with_union" | "ref" | "float_bounds" | "unanchored_pattern" | "long_repetition";
  readonly message: string;
}

type Json = Record<string, unknown>;

/** Bounded repetitions above this length expand into long optional chains in GBNF. */
const MAX_GBNF_REPEAT = 64;

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

function walk(node: unknown, path: string, visit: (node: Json, path: string) => void): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) => walk(item, `${path}[${i}]`, visit));
    return;
  }
  if (!isObject(node)) return;
  visit(node, path);
  for (const [key, value] of Object.entries(node)) {
    if (key === "const" || key === "enum" || key === "default" || key === "examples") continue;
    walk(value, `${path}/${key}`, visit);
  }
}

export function lintSchemaFor(dialect: GrammarDialect, schema: Json): SchemaLintIssue[] {
  if (dialect !== "llamacpp-gbnf") return [];
  const issues: SchemaLintIssue[] = [];
  walk(schema, "#", (node, path) => {
    const union = node["anyOf"] ?? node["oneOf"];
    if (node["properties"] !== undefined && union !== undefined) {
      issues.push({ path, rule: "properties_with_union", message: "properties next to anyOf/oneOf is skipped by the GBNF converter" });
    }
    if (typeof node["$ref"] === "string" && path !== "#") {
      issues.push({ path, rule: "ref", message: "nested $ref is not resolved reliably" });
    }
    if (node["type"] === "number" && (node["minimum"] !== undefined || node["maximum"] !== undefined)) {
      issues.push({ path, rule: "float_bounds", message: "minimum/maximum only apply to integers" });
    }
    const pattern = node["pattern"];
    if (typeof pattern === "string" && !(pattern.startsWith("^") && pattern.endsWith("$"))) {
      issues.push({ path, rule: "unanchored_pattern", message: "pattern must be anchored with ^…$" });
    }
    for (const key of ["maxLength", "maxItems"] as const) {
      const bound = node[key];
      if (typeof bound === "number" && bound > MAX_GBNF_REPEAT) {
        issues.push({ path, rule: "long_repetition", message: `${key} ${bound} compiles to a very slow grammar` });
      }
    }
  });
  return issues;
}

/** A union whose branches are all objects told apart by one `const` property (a discriminated union). */
function discriminatorOf(branches: unknown[]): string | null {
  if (branches.length < 2 || !branches.every((b) => isObject(b) && isObject(b["properties"]))) return null;
  const first = (branches[0] as Json)["properties"] as Json;
  for (const key of Object.keys(first)) {
    const isConst = branches.every((b) => {
      const prop = ((b as Json)["properties"] as Json)[key];
      return isObject(prop) && prop["const"] !== undefined;
    });
    if (isConst) return key;
  }
  return null;
}

function mergeDiscriminatedUnion(branches: Json[], discriminator: string): Json {
  const properties: Json = {
    [discriminator]: { type: "string", enum: branches.map((b) => ((b["properties"] as Json)[discriminator] as Json)["const"]) },
  };
  for (const branch of branches) {
    for (const [key, value] of Object.entries(branch["properties"] as Json)) {
      if (key !== discriminator && properties[key] === undefined) properties[key] = value;
    }
  }
  return { type: "object", properties, required: [discriminator], additionalProperties: false };
}

/** Rewrites a schema into the subset llama.cpp's GBNF converter enforces. Pure; returns a new object. */
export function flattenForGrammar(schema: Json): Json {
  const rewrite = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (!isObject(node)) return node;
    const union = (node["oneOf"] ?? node["anyOf"]) as unknown;
    // A plain union of alternatives compiles to a GBNF alternation and is kept. Only a union sitting next to
    // `properties` is unsupported: merge it into those properties (or drop it), and let Zod do the checking.
    if (Array.isArray(union) && isObject(node["properties"])) {
      const { oneOf: _o, anyOf: _a, ...rest } = node;
      const discriminator = discriminatorOf(union);
      if (!discriminator) return rewrite(rest);
      const merged = mergeDiscriminatedUnion(union as Json[], discriminator);
      const required = [...new Set([...(Array.isArray(rest["required"]) ? (rest["required"] as unknown[]) : []), discriminator])];
      return rewrite({ ...rest, properties: { ...(rest["properties"] as Json), ...(merged["properties"] as Json) }, required });
    }
    const out: Json = {};
    for (const [key, value] of Object.entries(node)) {
      if ((key === "maxLength" || key === "maxItems") && typeof value === "number" && value > MAX_GBNF_REPEAT) continue;
      if (key === "pattern" && typeof value === "string" && !(value.startsWith("^") && value.endsWith("$"))) continue;
      if ((key === "minimum" || key === "maximum") && node["type"] === "number") continue;
      out[key] = key === "const" || key === "enum" ? value : rewrite(value);
    }
    return out;
  };
  return rewrite(schema) as Json;
}

/** The schema to send for a backend: flattened for llama.cpp, unchanged elsewhere. */
export function schemaForDialect(dialect: GrammarDialect | undefined, schema: Json): Json {
  return dialect === "llamacpp-gbnf" ? flattenForGrammar(schema) : schema;
}
