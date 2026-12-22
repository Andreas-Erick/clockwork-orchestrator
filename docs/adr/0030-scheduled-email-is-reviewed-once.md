# 0030. Scheduled email work is finished first and reviewed once

Date: 2026-12-22. Status: accepted.

## Context

A scheduled inbox run stopped at its first label change or draft, so what waited in the morning was a question and not a result. Closing the window ended the app, and a run that was waiting for approval was marked failed at the next start. Asking for each change in turn also wears down the attention that approvals depend on (docs/research/engagement-research.md, section 2).

## Decision

- **Set aside, not approved.** In a scheduled run, `gmail_label` and `gmail_draft` are recorded as `set_aside` and the run goes on. The model is told that the change waits for the user and is not done. Nothing reaches the mailbox. No other tool works this way: file changes, commands, web calls and connected tools still stop at the Approval Gate (ADR-0004, ADR-0015). In a sensitive folder every call still asks, labels and drafts included.
- **One page to decide on.** "Review email changes" groups the label changes, shows each draft in full, and lists the emails the run read and left alone. Labels can be approved together. Drafts are approved one at a time, because each one goes out in the user's name once they send it. The note about text written by other people (ADR-0015) stays on every card.
- **Checked again when approved.** The change runs with the arguments shown on the page, or with the user's edit. A draft says so when a newer message has arrived in its thread since the run read it.
- **Proposals outlive the app.** They are kept through a quit and a crash. A folder with undecided proposals can't be removed.
- **The app stays in the tray.** Closing the window keeps the desktop app running when a schedule is on. The first time, it asks. Quitting while a task runs asks too. Starting at sign-in is off until the user turns it on.
- **One notice per run.** A run that finished, failed or needs an answer gives one notice, and clicking it opens that run. A task started by hand that ends within a minute gives none. There are no notices about not using the app.
- **A schedule nobody reads says so.** After five finished runs in a row that were never opened, the schedule list mentions it. Nothing is switched off by itself.
- **Outcomes are counted on this PC.** "What came of it" counts tasks, starts, drafts and labels per week, including failures and refusals, from data already stored. Nothing is sent, and there is no "time saved" figure, because the app can't measure that.

## Consequences

- An unattended run can now read more mail before the user looks, because it no longer stops at the first change. It still can't change or send anything.
- The model plans later steps without knowing whether a proposal will be accepted. For labels and drafts this is harmless. It would not be for file changes, which is why they still wait.
- A draft can be out of date by the time it is read. The newer-message note covers replies in the same thread only.
- While the app stays in the tray it keeps its memory in use. Models are still unloaded by the engine's own timer.
