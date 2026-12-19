# 0027. Answers that rest on the model's memory are marked

Date: 2026-12-19. Status: accepted.

## Context

Recalling facts without a source is where local models fall furthest behind: about 17% right against 79% for a frontier model on one independent test, and some guess instead of saying that they don't know (docs/research/capability-gap-research.md, 2.2). Neither voting nor more thinking adds knowledge. An answer from memory looked exactly like one read from a document.

## Decision

- A reply gets the line "From the model's memory. Nothing was looked up." when it used no document, folder passage, email or calculation, and it states names, dates or figures the user didn't write.
- Code decides this, not the model. Requests about the user's own text, for code, and for invention (stories, ideas) are left out, so the line stays rare enough to be read.
- **Look this up** opens a research report with the question filled in and web search on. Each search still waits for approval.
- No percentage. Confidence figures are poorly calibrated and lower trust in right and wrong answers alike.

## Measurement

36 factual questions with known answers, asked without a source and with thinking off (2026-12-19):

| Model | Right | Wrong | Said it didn't know |
|---|---|---|---|
| qwen3:8b | 26 | 10 | 0 |
| qwen3.8:27b | 32 | 4 | 0 |
| gemma4:26b-a4b | 35 | 1 | 0 |

- Adding "If you aren't sure of a fact, say so instead of guessing" to the system prompt changed nothing that matters: 9, 2 and 1 wrong, and still not one "I don't know". It was left out.
- The line appeared on 102 of these 108 answers, and on all 15 wrong ones.
- These questions are easier than published recall tests, so the shares of right answers say little about obscure facts.

## Consequences

- The name check relies on capital letters. In German every noun has one, so the line shows more often there.
- The line says where an answer came from, not whether it is wrong.
