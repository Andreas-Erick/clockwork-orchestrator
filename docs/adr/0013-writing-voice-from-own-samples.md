# ADR-0013: The user's writing voice, measured from their own samples

Status: Accepted · Date: 2026-12-12

## Context

Replies and drafts should sound like the user, not like a generic
assistant. The user also wants "humanised" text: natural writing
without the stock phrasing that marks text as generated. Fine-tuning a
model on the user's writing needs Python and a training setup this
machine doesn't have, and it would tie the voice to one model.

## Options considered

1. **A fixed "be natural" instruction.** It doesn't capture the user's
   habits, and small models ignore vague style requests.
2. **A LoRA fine-tune on the user's emails.** It works only on one
   model, needs a training stack, and has to be retrained after each
   model change.
3. **Style from samples, applied in the prompt: measurements in code,
   a description the user owns, and short excerpts, plus a code check
   for stock phrasing afterwards.** Chosen.

## Decision

- **Samples:** the user pastes emails or other writing, or imports their
  recent sent emails from Gmail. Import keeps only their own words:
  quoted history, forwarded headers and "--" signatures are stripped.
  Samples stay in the local database (`voice_samples`).
- **Measurements:** [`voice.ts`](../../packages/server/src/voice.ts)
  measures, in code and over message bodies (greeting and closing lines
  excluded):
  - sentence length and its spread, paragraph length
  - contractions, exclamations, questions and dashes
  - British or American spelling (distinctive endings only, with a
    list of words that look like either)
  - greeting and sign-off patterns, including the name under the
    sign-off
  - emoji

  These become plain rules.
- **Description:** "Describe my style for me" asks a local model for 5–7
  bullet points on style only, with no quotes or personal details. The
  user reads it and edits it; their text is what the model follows.
- **"My voice" in chat** adds the rules, the description, up to three
  short excerpts (marked "style only") and a stock-phrase ban to the
  system prompt. After the reply, code checks it against a list of
  stock phrases, skipping any the user wrote themselves. Any found
  trigger one rewrite, kept only if it has fewer. The receipt shows
  the result.
- **Tasks that draft email** with `gmail_draft` get the same voice block
  in the worker's instructions. It is the same block for every step of
  the task, so the prompt prefix stays stable.

## Consequences

- **The voice works with any model and changes take effect at once.**
  How well the voice is followed depends on the model, and the Writing
  Bench is where to measure it.
- **The stock-phrase list is a blunt instrument.** It catches known
  tics, not every unnatural sentence. The user's blind A/B choices in
  the Writing Bench cover the rest.
- **The first real run exposed two bugs, now fixed:** greetings were
  counted as sentences (sentence length came out as about 6 words), and
  the model signed off "[Your Name]" because the name wasn't captured.
- **Excerpts carry private text into prompts.** They go only to local
  models. The data folder is outside the model's file tools (ADR-0009),
  so the samples can't be read back through a task.
