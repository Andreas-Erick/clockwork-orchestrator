# 0029. Auto thinks before answering a question about a document

Date: 2026-12-19. Status: accepted.

## Context

Auto looked only at the wording of a message, so a question about an attached paper almost never got thinking. Published results disagreed on whether thinking helps there, and none used the app's limit of 2,048 thinking tokens or 4-bit weights (docs/research/capability-gap-research.md, 5.2).

## Measurement

Twelve invented documents with 48 questions (`reading-set.ts`), through the app's own chat on the reference machine, graded by code. Two answers per question for the 8B, one for the 27B (its first question was answered once more without thinking). "Combine" needs two or more places in the document.

| Model | Questions | Right, thinking off | Right, thinking on | Difference (95% interval) | Time per answer |
|---|---|---|---|---|---|
| qwen3:8b | combine (24) | 35% | 85% | +50 points (+30 to +70) | 2.6 s to 18.6 s |
| qwen3:8b | one place (12) | 100% | 100% | none | 0.7 s to 6.1 s |
| qwen3:8b | not in the text (12) | 100% | 96% | can't tell | 0.4 s to 7.4 s |
| qwen3.8:27b | combine (24) | 92% | 100% | can't tell (-1 to +22) | 9.8 s to 17.4 s |
| qwen3.8:27b | one place, not in the text (24) | 100% | 100% | none | about 3 s to 4-10 s |

gemma4:26b-a4b, thinking off only: 21 of 24 combine questions right at 1.9 s each.

## Decision

- With a document or folder attached, Auto uses Balanced for questions. Summaries, writing requests and messages without a source are unchanged, and an effort the user picks always wins.
- All questions, not only those that look hard: wording doesn't show how many places an answer needs, and a rule tuned to the test's wording would look better than it is.
- Only levels the model lists are sent. Deep asked Qwen3.8-27B for `high`, which it doesn't have, and Ollama silently used its default.
- The comparison of app versions has a switch for this rule.

## Consequences

- Lookups in a document take several seconds longer, mostly with small models.
- The documents are short and in English, and the 27B was near its ceiling, so a gain there is unproven. Folder search wasn't measured separately.
- Reports and delegated steps still run without thinking.
