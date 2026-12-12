# ADR-0012: Academic mode with deterministically checked IEEE citations

Status: Accepted · Date: 2026-12-12

## Context

Academic writing is one of the app's main uses, and the user's style
is IEEE numeric citations. Small local models fabricate references
easily: plausible authors, titles, years and page numbers that don't
exist. A fabricated reference in a paper is worse than none, and asking
the model to be careful doesn't prevent it.

## Options considered

1. **Prompt only** ("cite your sources, don't invent any"). Cheap, but
   nothing catches the failures.
2. **A model reviewer checking the citations.** It suffers the same
   unreliability (ADR-0011), and it is slower.
3. **Number the sources the model is shown, then check every citation
   in code.** Chosen.

## Decision

[`academic.ts`](../../packages/server/src/academic.ts), used by chat
when the composer's style is *Academic (IEEE)*:

- **Numbering:** the documents behind the retrieved folder passages are
  numbered [1]..[k] in order of first appearance, and an attached
  document comes next. For each one the app records the pages the model
  was actually shown (`#page=N` chunks, or `[page N]` markers in an
  attachment).
- **Prompt:** every passage is relabelled with the exact citation to
  use (`cite="[1, p. 6]"`). The system prompt lists the sources and
  pages, and requires IEEE citations, a References section with only the
  cited sources, and no invented source, author, title, year, page or
  DOI. With no sources, the model is told to write without citations
  and mark gaps as [citation needed].
- **Check:** after the reply, a parser reads in-text citations ([1],
  [1, 3], [1–3], [2, p. 6], [2, pp. 6–7]) and the References list.
  Errors are a source number that wasn't given, a page that wasn't
  shown, a cited source missing from References, and a References entry
  that isn't a given source. Warnings are a listed but uncited source,
  and no citations at all in a long answer. Years in brackets, Markdown
  links and "[page N]" aren't read as citations.
- **Repair:** on errors, the model gets one repair pass with the
  problems and the allowed sources. The repair is kept only if it has
  fewer errors. Whatever remains goes on the receipt as plain sentences
  ("Citation check"), with an amber chip, never hidden.

## Consequences

- **Fabricated citations are caught, not wrong claims.** The check
  proves every citation points to a source and page the model was
  shown. It doesn't prove the cited page says what the sentence claims.
  The Writing Bench's checklist judge and the user's own reading cover
  that.
- **Reference details come only from the sources' own text.** Author
  and year are written only if the PDF's text states them, usually on
  page 1, so a retrieved passage may not include them.
- **Pages count only if they were retrieved:** citing a real page of a
  real paper is flagged if that page wasn't among the retrieved
  passages, because the model never saw it.
- In the first real run (Qwen3 8B, two papers) the reply cited the right
  pages with a correct IEEE reference list, and passed the check without
  a repair.
