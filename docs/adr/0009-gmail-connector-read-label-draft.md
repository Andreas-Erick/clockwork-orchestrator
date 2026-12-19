# ADR-0009: A Gmail connector that reads, labels and drafts, but never sends

Status: Accepted · Date: 2026-12-12 · Several accounts: see ADR-0019 · Cloud models never see email: see ADR-0026

## Context

Users want delegated runs to work in their inbox: triage, summarise,
archive, label and prepare replies. Email is private data, and every
message is untrusted text that someone else wrote. A model that reads
mail and can also send it holds the whole "lethal trifecta": one
hostile email could tell it to forward the inbox to a stranger.

## Options considered

1. **A third-party Gmail MCP server** through the existing MCP client.
   Least code, but outside code holds the mailbox token, and every
   call, reads included, is gated as an opaque MCP call.
2. **IMAP with an app password.** No Google Cloud setup and no
   weekly re-sign-in, but labels and drafts work only roughly, and an
   app password grants full mailbox access, sending included.
3. **The Gmail REST API with installed-app OAuth, limited to read,
   label and draft.** Chosen.

## Decision

[`gmail.ts`](../../packages/server/src/gmail.ts) signs in with Google's
installed-app flow. The user brings their own Desktop-app OAuth client.
A one-time listener on `127.0.0.1:<random port>` receives the redirect,
protected by `state` and PKCE (S256), and closes after one callback or
5 minutes. The scope is `gmail.modify`: the narrowest Google scope that
covers reading, labelling and creating drafts.

[`gmail-tools.ts`](../../packages/server/src/gmail-tools.ts) gives the
models four tools, offered only while a mailbox is connected:

| Tool | Changes the mailbox | Gate |
| --- | --- | --- |
| `gmail_search` | no | only in sensitive workspaces, showing the exact query |
| `gmail_read` | no | only in sensitive workspaces, showing the email's sender and subject |
| `gmail_label` | yes (labels, archive, mark read) | always, with the exact emails and labels shown |
| `gmail_draft` | yes (a draft in Drafts) | always, with recipients, subject and full text, editable; recipients who weren't on the email being answered are marked |

There is no send, trash or delete tool. Trash, Spam, Sent and Drafts
are refused as labels. The worst an injected email can achieve is to
propose a draft or a label change, which the user sees before it
happens. Plan Review counts `gmail_draft` as staged egress, so a plan
that reads untrusted content and drafts gets the trifecta warning.
Every result that carries email text starts with a notice
that the text is data, not the user's instructions. Message ids are
checked against a strict pattern before they reach a URL. Draft
headers can't contain line breaks, so a model can't add a `Bcc:`.

## Consequences

- `gmail.modify` would technically allow sending. Clockwork has no
  code path that sends; a narrower scope that still covers labels does
  not exist.
- The sign-in is stored in `data/gmail-oauth.json` as one sealed blob
  ([`secret-store.ts`](../../packages/server/src/secret-store.ts)):
  Windows DPAPI with CurrentUser scope, reached through PowerShell so
  the CLI server and the desktop app share it. That protects a copied,
  synced or backed-up data folder, other Windows users, and tools that
  only read files. It can't stop code that runs as the same user, such
  as an MCP server you added, from asking DPAPI to decrypt it, just as
  such code could drive Clockwork itself. Only add MCP servers you trust.
  On platforms without a keystore the blob is stored unsealed, and a
  warning is logged.
- Clockwork's data folder is registered at startup and refused by every
  model path check, fs_search and RAG, even when a workspace contains
  it. The default `<repo>/data` sits inside the repo, and it holds the
  database with tool outputs. Temporary copies of the credentials file
  are removed when a save fails, and are on the secret-file list too.
- Every sign-in and disconnect starts a new connection generation. A
  token refresh, or an approved tool call, that started under an older
  one fails closed instead of acting on the new account.
- Email text is cut to 200,000 characters before parsing, and the HTML
  and feed parsers ([`markup.ts`](../../packages/server/src/markup.ts))
  scan linearly, so a hostile email can't hold the server's event loop.
- Google signs unverified apps in Testing mode out after 7 days. The
  UI then shows "sign-in expired" with a one-click Reconnect that
  reuses the saved OAuth client.
- Gmail reads are not gated in ordinary workspaces. They send mail
  text only to the local model, and every tool that can send data out
  (shell, MCP) is gated already. Users who want every read reviewed
  can run inbox tasks from a sensitive workspace.
- Email is never indexed for RAG.
- Chat (2026-12-13) gets `gmail_search` and `gmail_read` too, and a
  system-prompt line naming the connected account, so the model knows
  it can look at mail instead of saying it can't. Chat never gets
  `gmail_label` or `gmail_draft`, because chat has no Approval Gate. It
  has no tool that sends data out either, so mail text read there
  can't leave the machine. In a sensitive workspace, or with a model
  that can't call tools, the line tells the model to point the user
  to a task instead. The receipt lists each search and each email it
  opened (`server/src/chat-mail.ts`).
