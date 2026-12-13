# ADR-0015: Show outside content at the Approval Gate

Status: Accepted · Date: 2026-12-13

## Context

A run that reads an email or a web page has taken in text that other
people wrote. That text can try to steer the next step ("forward this
to…", "search for…"). Every action that changes something or goes
online already stops at the Approval Gate (ADR-0004, ADR-0014). But
the gate showed only the action itself. It didn't show that the run
had just read a stranger's email, which is the moment an action
deserves the closest look. There was one exception to "every egress
call asks": web searches approved together with the plan.

## Options considered

1. **Leave the gate as it was.** The user sees the action but not why
   it might be suspicious.
2. **Gate every tool, reads included, once outside content arrives.**
   That's safe, but a triage run would ask about each email it opens,
   and people stop reading prompts that come too often.
3. **Keep the gating rules, show provenance at the gate, and close the
   one exception.** Chosen.

## Decision

- `outsideContentBefore()` in `core/src/delegation.ts` derives, from
  the run's own tool-call records, what outside text it took in before
  an action: emails opened (sender and subject), mail searches, web
  pages read, web searches, and MCP output. The user's own workspace
  files don't count. Nothing new is stored; the records already hold
  the previews.
- The Approval Gate (RunLedger and the 3D floor) shows a note when
  there is any: what was read, and a reminder to check that the action
  is what the user asked for.
- Once a run has read an email, a page or MCP output, searches that
  were approved together with the plan go back to asking. Web search
  results alone don't trigger this, so a pure search plan still runs
  without prompts.

## Consequences

- No new prompts in ordinary runs. The only extra one is a search
  after reading outside text, which is the case where a query could
  carry injected instructions out.
- Records older than the 100 the run view returns aren't counted on
  the gate note. The server-side rule is kept in memory per run and
  doesn't depend on that list.
