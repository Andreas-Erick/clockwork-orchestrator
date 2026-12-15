# ADR-0019: Several Gmail accounts, one key

Status: Accepted · Date: 2026-12-15

## Context

ADR-0009 connected one mailbox. Users who keep a personal and a work or
university address had to disconnect one to use the other, and pasted
their Google key again each time.

## Options considered

1. **One key per account.** Each account pastes its own Desktop-app
   OAuth client. Most setup work, and nothing gained: one key can sign
   in any address that is listed as a test user.
2. **One key, many sign-ins.** Chosen. The key pasted for the first
   account is saved and reused by "Add another account". Google's
   account chooser (`prompt=consent select_account`) picks the address.
3. **A switch for the "active" account.** Simple for the tools, but the
   user would have to flip it before every question, and a task that
   triages two inboxes couldn't.

## Decision

[`gmail.ts`](../../packages/server/src/gmail.ts) keeps a list of
accounts. Each saved account keeps the key it signed in with, because a
refresh token works only with its own key. The file is version 3: one
sealed blob with the key for new sign-ins and every account. A version 2
file (one account) loads as a list of one and is rewritten as version 3
on the next change. Saves and removals run one at a time.

Each account has its own access token, refresh, label cache and expiry.
Signing an account in again, or removing it, retires every client that
was pinned to the old sign-in (SEC-03 now holds per account). Adding a
second account no longer affects the first. Removing an account revokes
only its token; removing the last one also forgets the key.

The tools take an optional `account`:

- `gmail_search` without it searches every connected account, merges
  the results newest first (still at most `max`), and tags each line
  with `account=`. An account that fails is named in the result; the
  others still answer.
- `gmail_read`, `gmail_label` and `gmail_draft` need it when several
  accounts are connected, because message ids belong to one mailbox.
  Without it they return an error that names the accounts, so the model
  can call again. With one account it stays optional.

The chat system line and each task step that has Gmail tools name the
connected accounts. Gate previews already showed the account; a search
over all accounts shows them all.

API: `GET /api/gmail` returns `{ accounts: [{ email, state, error }],
pending, error }`. `POST /api/gmail/reconnect` takes an optional
`{ account }` (sent to Google as `login_hint`); without it, it adds an
account. `DELETE /api/gmail/sign-in` cancels a waiting sign-in, and
`DELETE /api/gmail/accounts/:email` removes one account.

## Consequences

- Every extra address must be added as a test user of the key in
  Google Cloud, or Google answers access denied. The UI says so next to
  "Add another account".
- A search over two accounts makes twice the Gmail calls. `max` still
  caps what the model reads.
- One sign-in can wait for Google at a time, as before.
