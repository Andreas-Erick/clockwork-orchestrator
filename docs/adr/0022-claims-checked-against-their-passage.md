# 0022. Claims are checked against their passage with one token

Date: 2026-12-18. Status: accepted.

## Context

Code checks whether a summary's figures and page numbers exist in the document, and whether a citation names a source that was given. Neither notices a real figure attached to the wrong thing. Asking a small model to review its own answer doesn't help either.

## Decision

After a summary of a document, an academic reply or a research report, each statement is shown to the loaded model next to the passage it cites (or the best keyword match), with a yes/no question. The answer is read from the probabilities of the first token. Statements below 0.5 get one repair pass, which is kept only when fewer statements fail and no other check gets worse.

The relevance gate of folder search uses the same one-token reading: a vector search always returns something, so a hit alone no longer counts as grounded.

## Measured (2026-12-18, one laptop, Q4_K_M)

| | qwen3.8:27b | qwen3:8b |
|---|---|---|
| 40 hand-written false claims caught (20, each with and without its page) | 40 | 37 |
| 40 hand-written true claims kept | 39 | 39 |
| Statements from two real summaries accepted | 23 of 24 | 23 of 24 |
| Time per statement (GPU throttled) | about 4 s | about 1 s |

The first version showed the model the whole document and then only the cited page. On the same 24 real statements it accepted about half. A summary sentence joins facts from several pages while citing one, so the passage is now the cited pages plus the best keyword matches, up to 9,000 characters, without the document in front. The 24 statements weren't labelled by hand, so the flagged one may be a real error. It joins facts from six pages, more than the window holds.

## Consequences

- The receipt says "12 of 14 statements supported" and quotes the open ones. It never says "verified": about one verdict in four was wrong across domains in published tests of larger checkers.
- At most 16 statements are checked per reply. The receipt says how many were not.
- The user can correct a verdict. After 100 corrections for a model (at least 10 of each kind), two numbers are fitted that adjust its probabilities.
- An engine without token probabilities still works: the one word it writes counts.
- It costs one short call per statement. On a slow GPU a long summary adds about a minute.
