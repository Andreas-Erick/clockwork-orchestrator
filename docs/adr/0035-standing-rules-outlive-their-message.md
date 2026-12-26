# 0035. Standing rules outlive the message they were in

Date: 2026-12-26. Status: accepted.

## Context

A chat sends the model only its last 6,000 tokens or so. What the user said earlier survives in a short summary. Its rules were found by keyword ("must", "never", "don't"), which missed "Reply in Dutch from now on" and four of five other ordinary phrasings. Older messages were also read again every turn, so the first rules filled the list: of 15 rules given one per turn, the last three were never recorded. A rule could not be taken back.

Published work points the same way: summaries of long histories drop most standing rules, and a separate list filled by a small model keeps 90–95% of them ([2608.11242](https://arxiv.org/abs/2608.11242), docs/research/local-model-use-research.md, R13).

## Decision

- **The loaded model reads each message once, when it leaves the window.** It lists the instructions in the message, says for each whether it holds now or always, and names current rules the message cancels. Code keeps only the ones that always hold (`server/src/standing-rules.ts`).
- **Both kinds are asked for.** Asked for rules only, an 8B took 7 of 16 one-off requests for rules. With a place for both it told them apart.
- **Only the user's own words.** A rule must stand in the message word for word, or it is dropped. The model is told that pasted and quoted text sets no rules.
- **The newest rules win.** The list holds 20. Everything else in the summary is worked out afresh each turn, so nothing old can block something new.
- **It never holds up a reply for long.** At most three messages are read per turn, with the chat's own context size, so the model isn't loaded again. A long chat from before this change catches up over a few turns. When a reading fails, the keyword matches of that message are used and it isn't asked about again.

## Consequences

- Once a chat outgrows the window, a turn costs one more short call: about 1.4 s with `qwen3:8b` on the reference laptop.
- On 16 messages not used while writing the prompt, `qwen3:8b` found 6 of 6 rules, took none of 7 one-off requests for a rule, and handled 3 of 3 checks on taking a rule back. `qwen3.8:27b` did the same, at about 2.5 s a message. That is a small check, not a benchmark.
- A message that takes a rule back is sometimes kept as a rule too ("You can answer in English again."). It says what the user wants, so it does no harm beyond a line in the list.
- A rule pasted from someone else's text can still get through if the model misjudges it. It then steers replies only: anything that changes files or mail still stops at the Approval Gate (ADR-0004).
- The list is shown under "Summary of earlier messages" but can't be edited there.
