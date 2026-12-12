# ADR-0014: Per-task web research, every call approved

Status: Accepted · Date: 2026-12-12

## Context

Research is one of the app's main uses. Sometimes the user's own
documents are enough. Sometimes they need papers or pages that aren't
on the machine yet. The user asked to be able to do both. Going online
breaks the app's local-first promise. It also completes the "lethal
trifecta" for any task that has private data, because a query or an
address can carry that data out.

## Options considered

1. **A global "allow web" setting.** It is convenient, but every task,
   including ones reading private mail, could reach the web.
2. **Web tools without approval, gated only at plan review.** Text
   injected into a page or email could steer later queries without
   anyone seeing them.
3. **A per-task opt-in, with every search and page read stopped at the
   Approval Gate, showing exactly what leaves the machine.** Chosen.

## Decision

- **Per-task opt-in:** a task gets `web_search` and `web_read`
  ([`web-tools.ts`](../../packages/server/src/web-tools.ts)) only when
  it was started with "Web research" ticked (`tasks.web_research`).
  Otherwise the planner never sees them, and a call naming them anyway
  is refused before anything is contacted. Re-plans keep the choice.
- **Every call is approved by default:** both tools are classified as reading
  untrusted text and sending data out. Calls that send data out now
  always wait at the gate (`gated = mutating || sensitive || egress`),
  and the preview shows the exact query or address. Plan Review's
  trifecta warning covers them.
- **Approving a plan's searches together:** at Plan Review, a web-research
  plan can approve its searches in one step. Each search then runs
  without its own gate, but still appears in the run as it happens. Page
  reads still ask every time. The option is refused (`searchesWithoutAskingBlocker`
  in core, checked again on the server) when the folder is sensitive or
  the plan also reads anything private (files, email, MCP results): a
  search query could carry that text out.
- **Sources** ([`web-search.ts`](../../packages/server/src/web-search.ts)):
  - keyless scholarly search: OpenAlex (papers, with abstracts rebuilt
    from its inverted index), arXiv (Atom, parsed with the linear
    scanners) and Wikipedia
  - general web search through Brave Search with the user's own API
    key, sealed with the OS keystore (`sealed_secrets`)
  - only the query is sent, with a generic User-Agent and no contact
    details
- **Page reading** returns HTML as text (the `<main>`/`<article>` part,
  without menus, headers, footers and sidebars), or an online PDF
  through the PDF worker. It is capped at 12,000 characters, with a
  note that the text is untrusted.
- **Address guard** ([`web.ts`](../../packages/server/src/web.ts)):
  every connection resolves its hostname through a lookup that refuses
  loopback, private, link-local (cloud metadata), CGNAT, multicast and
  documentation ranges. The check runs at connect time, on every
  redirect hop, so DNS rebinding can't slip past it. Only http(s) is
  allowed, with no credentials in the address, a 20 s deadline and a
  size cap.

## Consequences

- **Research tasks ask often.** Approving the plan's searches together
  removes most of the clicks for pure web research, but page reads and
  any task touching private data still ask one by one.
- **Search is only as good as the sources.** OpenAlex and arXiv cover
  scholarly work well; general web search needs the user's Brave key.
- **Web research is for tasks, not chat.** Chat has no approval flow for
  outbound calls, so a quick lookup means starting a small task.
- **First real run:** OpenAlex, arXiv and Wikipedia each answered in
  under a second and parsed correctly. Reading a Wikipedia article
  showed menus taking the text budget, which led to the main-content
  extraction.
