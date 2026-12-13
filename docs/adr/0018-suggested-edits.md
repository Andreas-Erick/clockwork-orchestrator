# ADR-0018: Suggested edits the user accepts one by one

Status: Accepted · Date: 2026-12-13

## Context

Much of the user's work is writing: emails, summaries and papers.
Asking the chat to "improve this" returns a whole new version. The
user then can't see what changed, and a small model may quietly
change facts or citations.

## Options considered

1. **A rewritten version plus a diff.** Easy to make, but a full
   rewrite changes too much, and a word diff of a rewrite is noise.
2. **Small find-and-replace suggestions, each with a reason, reviewed
   inline.** Chosen.

## Decision

- The model gets the text in parts of at most 5,000 characters, split
  at paragraph breaks (`core/src/edits.ts`, `chunkForEdits`). For each
  part it returns structured output: `{find, replace, reason}` edits.
  The document is wrapped as data, and its tags are escaped.
- `locateEdits` places each edit by its exact text (or the same words
  with different whitespace) and drops any that aren't found, change
  nothing, or overlap a kept edit. The UI says how many were dropped.
- Small models often return a whole sentence or paragraph as one edit
  (qwen3:8b did, even when told not to). `splitEdit` runs a word-level
  LCS diff on each placed edit and splits it into the changed runs, so
  the review is word by word whatever the model returns. Applying all
  the pieces gives exactly the model's text.
- The editor (`EditorSheet.tsx`, header button Edit) shows each
  suggestion inline: the old text struck through, the new text
  highlighted, the reason on hover, and Accept, Reject and Undo
  buttons. "Apply" builds the new text from the accepted edits only
  (`applyEdits`), and the user can then ask for another pass.
- Text comes from pasting or from a file (.txt, .md, .tex, or .pdf
  through the existing PDF extractor). It leaves as Copy or Download.
  Nothing is written to disk by the server.

## Consequences

- A model that can't copy text exactly gets many suggestions dropped.
  The count is shown, so the user knows to pick a bigger model.
- A rewrite of a whole paragraph is outside what this tool does.
  That's chat's job.
