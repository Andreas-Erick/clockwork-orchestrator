# ADR-0016: Scheduled tasks that start on their own

Status: Accepted · Date: 2026-12-13

## Context

Inbox triage is a daily habit: the user wants it done before they sit
down, not started by hand each morning. The app has no background
service. It runs while the desktop window or the server is open.

## Options considered

1. **An OS scheduler (Windows Task Scheduler).** Runs with the app
   closed, but needs installer work and a second process with access to
   the data folder, and it ties the app to Windows.
2. **A timer in the server, with a catch-up on start.** Chosen. It only
   runs while the app is open, but it needs no new process or
   permission.

## Decision

- A schedule (`core/src/schedules.ts`, table `schedules`, migration 13)
  holds a task goal, folder, models, web-research choice, a local time
  and weekdays. The server checks every 30 seconds
  (`server/src/schedules.ts`) and starts an ordinary delegated task.
- A run missed while the app was closed starts once at the next start,
  if its time was within the last 12 hours. Older ones are dropped, so
  opening the app on Monday doesn't run Saturday's task. New and
  re-enabled schedules count from the moment they are saved, so they
  never fire at once.
- One run at a time: if the previous run is still going (for example,
  waiting for approvals), the next occurrence is skipped and the
  schedule says why.
- "Start the plan without asking" (`startWhenPlanned`) skips plan
  approval only. Every change, draft, send and web call still stops at
  the Approval Gate (ADR-0004, ADR-0015). A plan with a check command
  always waits for plan approval, because a check command runs without
  a gate and the user hasn't seen it. Searches are never pre-approved
  in scheduled runs.

## Consequences

- No runs while the app isn't running. The sheet says so.
- Changed by [ADR-0030](0030-scheduled-email-is-reviewed-once.md)
  (2026-12-22): the desktop app stays in the tray when its window is
  closed, and label changes and drafts are set aside for one review
  instead of stopping the run.
- An unattended run can read mail and files and use the model without
  anyone watching. That is the same as an approved plan's read-only
  steps. Sensitive folders still ask before every read.
