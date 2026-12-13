# ADR-0017: Research reports with approved searches and checked citations

Status: Accepted · Date: 2026-12-13

## Context

Research is one of the app's main uses. A delegated task with web
research (ADR-0014) can look things up, but its output is step
summaries, not a report. A small local model also does badly at
deciding by itself when it has read enough. The user wants a cited
report, and wants to control what leaves the machine.

## Options considered

1. **A delegated task with a "write a report" step.** It reuses the
   planner, but every search and page asks one by one, and the citations
   aren't checked against what was read.
2. **A fixed pipeline with three approval points.** Chosen.

## Decision

`server/src/research.ts`, routes `/api/research/*`, UI
`ResearchSheet.tsx` (header button Research):

1. **Plan** (local only): the model splits the question into at most
   five sub-questions, each with an optional web search query and
   source. The prompt tells it to put no private details in a query.
   Nothing is sent.
2. **Gather**: the user edits or removes queries, then sends them. Each
   query goes out once, exactly as shown. That click is the approval
   for those searches, like approving a plan's searches together
   (ADR-0014). The user's folder is searched with the RAG pipeline for
   each sub-question. Sensitive folders are refused.
3. **Report**: the user picks which sources to use and which pages to
   open (at most six). Opening a page sends its address, so it is off
   unless ticked; by default it's ticked only for the first result of
   each search. Unopened sources contribute their abstract. Sources
   are numbered with the academic-mode code (ADR-0012), extended with
   web sources, and wrapped as untrusted data. The report is checked
   with `checkIeeeCitations`, with one repair pass kept only if it has
   fewer errors. Remaining problems are shown, never hidden.

The finished report can be copied or saved as
`Research/<date> <title>.md` in the folder. The save never overwrites:
it adds " (2)" and so on. It is refused for read-only folders.

## Consequences

- The writer has no tools, so injected text in a page can only change
  the report's wording, which the user reads, and can't trigger
  actions.
- The source text is capped (5,000 characters a page, 32,000 in all)
  so the report fits a 16K context. Long pages are cut, and the
  citation check only knows what the model was given.
