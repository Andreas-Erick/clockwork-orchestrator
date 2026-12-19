# 0028. Sorting email from the user's own decisions, as a second opinion

Date: 2026-12-19. Status: accepted.

## Context

How someone files their mail is habit. A larger model doesn't know it either: in a study of one inbox, word counts with about 200 labels did as well as the best hosted models. The same classifier missed 18% of the emails that needed action (docs/research/capability-gap-research.md, 3.3 and 5.4). Clockwork threw away every correction the user made at the approval step.

## Decision

- A decision is stored when the user changes the proposed labels, takes an email out of the change, or ticks that the labels are right. A plain approval is not stored: agreeing without reading would teach the model its own mistakes.
- Stored per email: account, sender address, word counts of subject and snippet, the proposal and the choice. Not the text. Never from sensitive folders. Connections lists the decisions with delete; removing an account deletes its decisions.
- **Sender first.** Two or more decisions about a sender that all agree are shown to the model with the search results, and to the user on the approval card.
- **Words second, if they earn it.** From 200 decisions on, a logistic regression on word counts (plain TypeScript, no GPU) is trained on the older 80% and tested on the newest 20%, with a conversation never on both sides. It is used only when it is clearly better than going by the sender, by the same paired statistics as the benches.
- It is a second opinion. It marks proposals that differ. It never labels, hides or skips an email.

## Consequences

- The word model switches itself on or off per user, and Connections shows the measured shares and how many kept emails it would have archived.
- Word counts of private mail are still private data. They stay in the local database.
- Going by the sender needs decisions about that sender; for a new one there is usually no hint at first.
