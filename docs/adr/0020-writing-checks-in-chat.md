# ADR-0020: Writing guidance and checked limits in chat

Status: Accepted · Date: 2026-12-15

## Context

Chat told every model only "Be direct and concise." Writing requests
(email replies, document summaries, short pieces of prose) got no
guidance, and nothing checked the reply. Small local models often break
the limits users state ("under 120 words", "5 bullet points", "one
paragraph") and, when summarising, change or invent figures and page
numbers. Academic mode already had a deterministic citation check with
one repair pass (ADR-0012); plain writing had nothing like it.

## Options considered

1. **A judge model grades every reply.** Catches more, but adds a second
   model call (often a model swap) to every writing reply, and judge
   verdicts are unreliable on small models (ADR-0011 keeps them out of
   anything automatic for that reason).
2. **Longer system prompts only.** Cheap, but nothing checks that the
   model listened.
3. **A short directive per kind of writing, plus checks by code for what
   code can check, and one repair pass.** Chosen.

## Decision

[`writing-checks.ts`](../../packages/server/src/writing-checks.ts):

- **Kind.** Word rules read a request as an email, a summary or prose
  (or neither: code, calculation and questions are left alone). A
  summary is also any question about an attached document such as "what
  does this paper say". With no writing style chosen, the kind adds one
  short directive to the system prompt. Academic mode and other styles
  keep their own directive.
- **Limits.** Word limits (under, at most, between, about ±25%, "a
  200-word …"), a number of bullet points, and a number of paragraphs
  are parsed from the request and counted in the reply as a reader sees
  it: code blocks, headings and list markers don't count as words;
  headings and lists aren't paragraphs. In academic mode the References
  section is left out of the count.
- **Figures.** For a summary of an attached document, every figure with
  a decimal, a percent sign, a currency, a thousands separator or at
  least two digits must appear in the document or in the user's own
  request ("1,200" and "1200", "61%" and "61.0%" match). Page
  references must name pages the document's `[page N]` markers have.
  Lone small integers, list numbers and `[1]` citations are skipped.

When a check fails, the model gets one repair request listing the
problems; the repaired reply is kept only if it has fewer problems. The
receipt's `writingCheck` records the kind, the limits found, whether
figures were checked, the problems left and whether a repair was kept.
The UI shows it as a pill and a line in the receipt.

## Consequences

- A figure the model correctly derived (74 − 61 = 13 points) counts as
  not in the document. The repair request asks the model to show how a
  calculated figure follows instead of only removing it.
- A failed check costs one more model call, on the model already loaded.
- Word rules miss requests they don't recognise; those get the plain
  chat prompt, as before.
- Tasks (Delegate) and the Writing Bench are unchanged: the bench still
  measures the bare model, so its scores stay comparable with earlier
  runs.
