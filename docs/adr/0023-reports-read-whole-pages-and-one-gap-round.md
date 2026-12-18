# 0023. Reports read whole pages and get one gap round

Date: 2026-12-18. Status: accepted. Extends 0017.

## Context

A report's writer saw the first 5,000 characters of each opened page: the title, authors and introduction of a paper, never its results. An arXiv result opened the abstract page, whose text the search had already returned, and arXiv read a query's words as "any of these". Nothing checked whether a part of the question was left unanswered.

## Decision

- A page is read up to 400,000 characters and split into passages. The ones that best match its sub-question go to the writer, in their original order, with page numbers for PDFs. Ranking uses the same models as folder search. Authors, year and venue come from the search result.
- arXiv results link to the PDF. Every word is required first; with fewer than three papers, any of the words.
- After the first search, the model says which parts are still open and suggests one new search for each. The user edits, sends or skips them. There is never a second extra round, and the model doesn't decide when to stop: small models do that badly.
- "Write one part at a time" is offered as an experiment. The app, not the model, builds its reference list.
- Cited statements are checked against the passages they cite (0022).
- An OpenAlex key can be saved, sealed like the Brave key. It is sent as a header, and dropped when the site redirects to another one.
- Delegated tasks get the folder index as a read-only tool, `folder_search`, for indexed folders that aren't sensitive.

## Consequences

- More text from outside pages reaches the model. The writer still has no tools, and the gap round can only suggest a query the user has to send.
- A report takes longer: one call for the gaps, and one short call per cited statement (up to 30).
