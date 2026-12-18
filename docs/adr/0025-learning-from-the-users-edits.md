# 0025. Learning from the user's edits, by example only

Date: 2026-12-18. Status: accepted.

## Context

When the user rewrites an email draft before approving it, both versions are at hand and the difference was thrown away. Published work shows that earlier edits reused in similar situations reduce later editing. It also shows that stored memories leak into unrelated topics, and that models infer far more about a person than the evidence supports.

## Decision

- An approved email draft is stored with the version the model wrote. The text is kept only when the user changed it; otherwise just the count.
- The editor stores the changed paragraphs only when "Remember these changes" is ticked.
- The next text of the same kind gets the two most similar pairs as examples. Nothing is inferred from them and no rules are written. The prompt says not to reuse their names, dates or facts.
- Never from sensitive folders, never in benches, and only for emails and edits.
- Connections lists every pair, with delete, and shows the share of words the user changed per month. That share is the measure of whether this works.

## Consequences

- Examples cost a few hundred tokens in email prompts.
- A model could still copy a detail from an example. The approval step shows every draft before it is saved.
