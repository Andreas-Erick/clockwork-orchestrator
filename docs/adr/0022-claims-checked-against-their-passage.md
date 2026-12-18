# 0022. Claims are checked against their passage with one token

Date: 2026-12-18. Status: accepted.

## Context

Code checks whether a summary's figures and page numbers exist in the document, and whether a citation names a source that was given. Neither notices a real figure attached to the wrong thing. Asking a small model to review its own answer doesn't help either.

## Decision

After a summary of a document, an academic reply or a research report, each statement is shown to the loaded model next to the passage it cites (or the best keyword match), with a yes/no question. The answer is read from the probabilities of the first token. Statements below 0.5 get one repair pass, which is kept only when fewer statements fail and no other check gets worse.

The relevance gate of folder search uses the same one-token reading: a vector search always returns something, so a hit alone no longer counts as grounded.

## Consequences

- The receipt says "12 of 14 statements supported" and quotes the open ones. It never says "verified": about one verdict in four was wrong across domains in published tests of larger checkers.
- At most 16 statements are checked per reply. The receipt says how many were not.
- The user can correct a verdict. After 100 corrections for a model (at least 10 of each kind), two numbers are fitted that adjust its probabilities.
- An engine without token probabilities still works: the one word it writes counts.
- It costs one short call per statement. The passage goes before the claim so the engine's cache is reused.
