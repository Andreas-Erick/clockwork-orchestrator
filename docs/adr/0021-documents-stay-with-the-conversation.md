# 0021. Documents stay with the conversation, and go before it

Date: 2026-12-18. Status: accepted.

## Context

An attached document was used for one message. The stored message kept only its name, so a follow-up question reached the model without the document, and nothing said so. The question was also placed before the document, so the engine had to read the whole document again for every question (44 s against 1.8 s on a 27B model; see `docs/research/local-intelligence-research.md`, 2.1 and 2.10).

## Decision

- The text is stored once per conversation (`conversation_documents`) and used on every later turn until the user removes or replaces it. Deleting the conversation deletes it. The composer shows it.
- A document that fits a model's reliable working context (32K, models above about 10B) is sent whole, right after the system text. Everything that changes per turn (writing guidance, academic sources, the summary of older messages) goes with the question, so the start of the prompt stays identical and cached.
- Helper calls (rewriting, relevance, claim checks) use the same context size, because another size makes Ollama reload the model. They don't include the document: Ollama 0.40 kept it cached through six unrelated calls (12,231 of 12,743 tokens reused afterwards), and including it made the yes/no readings worse (0022).
- A longer document is read in parts that end at page boundaries. The answer is written from the original passages the notes point to, not from the notes alone. A follow-up reads only the parts that share its words. The receipt says how many parts were read and whether any notes were cut.

## Consequences

- One document per conversation. Attaching another replaces it, and the composer says so.
- Document text is now in the app's database, as conversations already were.
- Turning calculation tools on or off between turns still changes the start of the prompt for most models, so such a turn reads the document again.
- Token counts are estimated on the high side: an underestimate would let the engine drop the start of the prompt without an error.
