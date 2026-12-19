# 0027. Answers that rest on the model's memory are marked

Date: 2026-12-19. Status: accepted.

## Context

Recalling facts without a source is where local models fall furthest behind: about 17% right against 79% for a frontier model on one independent test, and some guess instead of saying that they don't know (docs/research/capability-gap-research.md, 2.2). Neither voting nor more thinking adds knowledge. An answer from memory looked exactly like one read from a document.

## Decision

- A reply gets the line "From the model's memory. Nothing was looked up." when it used no document, folder passage, email or calculation, and it states names, dates or figures the user didn't write.
- Code decides this, not the model. Requests about the user's own text, for code, and for invention (stories, ideas) are left out, so the line stays rare enough to be read.
- **Look this up** opens a research report with the question filled in and web search on. Each search still waits for approval.
- No percentage. Confidence figures are poorly calibrated and lower trust in right and wrong answers alike.

## Consequences

- The name check relies on capital letters. In German every noun has one, so the line shows more often there.
- The line says where an answer came from, not whether it is wrong.
