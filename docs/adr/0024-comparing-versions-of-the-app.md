# 0024. Comparing two versions of the app, with "can't tell" as a result

Date: 2026-12-18. Status: accepted. Extends 0011.

## Context

The Writing Bench sends its own prompt to a model, so it can compare models but not a change to the app's guidance, checks or reading. The last change was measured as 0.929 before and 0.915 after on about 60 verdicts a side, which couldn't have shown even a 5-point gain. The optimiser counted repeats of one case as separate evidence, and accepted a change that did nothing in about 3 of 10 runs.

## Decision

- Two versions run the same tests through the app's own chat, each with named parts switched on or off (guidance, statement check, follow-up rewriting, whole documents). The mailbox and stored lessons are never used, and the conversations are deleted.
- Each test is answered several times per version with the same seeds on both sides. Repeats are averaged inside a test, and only tests are resampled for the 95% interval, which is widened for small numbers.
- The result is better, worse or can't tell. Fewer than 6 tests is always can't tell. The app also says how big a difference the run could have shown.
- Tests can list facts an answer must contain, checked by code. Checks that never differed are listed, so they can be replaced.
- Blind choices work between versions too, with a two-sided sign test.
- The optimiser counts each case once, divides its threshold by the number of changes tried, and confirms the winner on cases it wasn't chosen on. With too few cases it says so instead of running.

## Consequences

- Small improvements usually come out as "can't tell". That is the honest answer with a handful of tests.
- Trying 6 changes needs at least 10 cases. A fresh install has fewer, so the optimiser needs pinned cases first.
- A comparison takes as many answers as tests × repeats × 2.
