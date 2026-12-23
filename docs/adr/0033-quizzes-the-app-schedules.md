# 0033. The app, not the model, runs a quiz

Date: 2026-12-23. Status: accepted.

## Context

Recalling something from memory, and doing it again after a gap, helps people remember it. The sources are in `docs/research/skills-research.md`. A teaching skill that relies on a model to keep notes and plan reviews needs file access and a strong model. The parts that matter most are simple enough for code.

## Decision

- **The model writes one question per passage.** It gives a question, an answer, wrong answers and the sentence that proves the answer.
- **Code checks the sentence is in the document.** If it isn't, the question is dropped and another passage is tried. The app says when it made fewer questions than asked. The quote shown is the document's own text.
- **The user answers from memory and marks themselves.** A small model grading free text would be wrong too often. Choices are offered as an easier way, mixed by code.
- **Code plans the repeats:** after 1, 3, 7, 14, 30, 60 and 120 days. A miss starts over tomorrow, a partly right answer keeps the gap. A quiz can end on a given day, such as an exam.
- **At most 20 repeats a day**, so a missed week doesn't pile up. Opening one quiz shows all its due questions.
- **Typed answers are not stored**, only the marks.

## Consequences

- The check proves that the quote is real, not that the answer is right. The quote is shown next to the answer, and a bad question can be removed.
- The figure "after a week or more, you still knew" comes from the user's own marks.
- There is no reminder. The due questions are shown when the quiz is opened.
