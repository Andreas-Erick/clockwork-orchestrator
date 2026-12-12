# ADR-0011: A Writing Bench graded by a checklist judge and blind human choices

Status: Accepted · Date: 2026-12-12

## Context

The app's main uses are writing: inbox triage and replies, PDF
summaries, research, general and academic writing, and natural
editing. The Regression Bench grades only with deterministic checks
(strings, regexes, numbers, JSON, plan shape), on purpose. Models are
unreliable judges of themselves, and the Horologist would learn to
please a judge instead of the user. But writing has no answer key, so
deterministic checks alone can't tell which model writes a better
reply or a more faithful summary.

## Options considered

1. **Deterministic checks only** (contains, banned phrases, word
   counts). Safe, but blind to faithfulness, tone and structure.
2. **A model judge giving each answer an overall 1–10 score.** Holistic
   scores are noisy, and favour length and the judge's own style.
3. **A per-item yes/no checklist judged by a different model, plus
   banned phrases checked by code, with the user's blind A/B choices as
   ground truth.** Chosen.

## Decision

[`writing-bench.ts`](../../packages/server/src/writing-bench.ts) keeps
writing cases apart from golden cases: a task, the instructions, the
material, a checklist of up to 12 items and a list of banned phrases.

- **Candidate:** each run asks the candidate once per case, using a
  short task framing from
  [`writing-samples.ts`](../../packages/server/src/writing-samples.ts).
- **Judge:** a judge model then answers every checklist item yes or
  no, with a reason, as schema-constrained JSON at temperature 0. An
  item it skips counts as not met.
- **Judge choice:** by default the judge is the largest installed model
  other than the candidate. When nothing else is installed it grades
  its own answer, and the run says so.
- **Banned phrases** are checked by code. They count in the score, but
  without the judge's verdicts an answer stays unscored.
- **Blind A/B:** pairs show two models' latest answers to the same case
  with the model names hidden, least-compared pairs first and sides
  shuffled. After the choice, the models and scores are shown. The
  summary reports, per task, each model's checklist score, the user's
  wins, losses and ties, and how often the judge agreed with the user.

Judged scores never award Chronometer Certificates or steer the
Horologist.

## Consequences

- **The judge can be lenient.** In the first real run it passed "reads
  like a person wrote it" for an edit that swapped one cliché for
  another. The agreement figure, built from the user's own choices, is
  how the user learns how far to trust it.
- **The seven built-in cases are invented samples.** The results mean
  something only once the user replaces them with real emails, papers
  and writing.
- **A large judge costs time:** each case is two model calls. With a
  27B judge, expect about 10–60 s per case.
