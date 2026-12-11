# ADR-0008: Movement Profiles and schema compilation at the provider seam

Status: Accepted · Date: 2026-12-11

## Context

Every call sent a global `min_p 0.1` and no other sampler settings,
while the current model cards disagree with that: Qwen3.x asks for
`min_p 0`, top-k 20 and "do not use greedy decoding"; Mistral Small 3.2
asks for temperature 0.15; Gemma 1–3 have no system role; the
DeepSeek-R1 distills ask for no system prompt. Separately, llama.cpp
compiles JSON Schema to GBNF and silently skips what it cannot express,
and long bounded strings (`maxLength: 4000`) compile into very slow
grammars.

## Options considered

1. **Per-call-site settings** in chat, delegation and the bench. Three
   places to keep right, and new call sites would forget.
2. **Engine Modelfile defaults only.** Depends on whoever packaged the
   model, and does nothing for system-role conventions.
3. **Wrap each provider once, at the composition root.** Chosen.

## Decision

[`packages/core/src/profiles.ts`](../../packages/core/src/profiles.ts)
holds a data table of family profiles from the lab model cards
(sampling per thinking / instruct mode, system-role handling, a
thinking-temperature floor, a structured-output temperature).
[`packages/server/src/profiles.ts`](../../packages/server/src/profiles.ts)
wraps every provider so each request gets its model's profile plus any
accepted per-model override (from the user or the Horologist), and so
structured-output schemas are compiled for the backend's
`grammarDialect` ([`schema-compat.ts`](../../packages/core/src/schema-compat.ts)).
Values a caller sets explicitly win, except that a thinking-mode Qwen
call is never run greedy. An unknown family keeps the previous
behaviour (`min_p 0.1` only). The profile tag (e.g. `qwen3/thinking@1+u2`)
is shown on receipts and stored with every Regression Bench run.

## Consequences

- One place to update when a model card changes; a profile version bump
  makes Chronometer Certificates ask for re-certification.
- The Zod parse after a structured call stays the authority: flattening
  a schema for llama.cpp only loosens the grammar, never validation.
- The research's claim that the plan's check union was the llama.cpp
  problem did not hold: a plain `oneOf` of objects compiles to a GBNF
  alternation and is kept. The real issue found was long bounded
  repetitions, which are now dropped from the grammar for llama.cpp.
