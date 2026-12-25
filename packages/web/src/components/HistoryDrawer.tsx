import { useEffect, useState } from "react";
import { SEARCH_CHATS, type ChatHit, type Conversation, type ConversationId, type MessageId } from "@co/core";
import { CHATS_PAGE, api } from "../api/client.ts";
import { formatRelative, modKey } from "../lib/format.ts";
import { matchesQuery } from "../lib/history-search.ts";
import { useModalDialog, useOlderPages } from "../lib/hooks.ts";
import { firstCursor, withoutShown } from "../lib/older-pages.ts";
import { OlderButton } from "./OlderButton.tsx";

interface Props {
  readonly open: boolean;
  readonly conversations: readonly Conversation[] | null;
  readonly loadError: string | null;
  readonly currentId: ConversationId | null;
  /** Deleted a moment ago and still undoable: not shown, although the server still finds them. */
  readonly hiddenIds: ReadonlySet<string>;
  readonly onClose: () => void;
  /** With a message: open the chat at that message. */
  readonly onOpen: (id: ConversationId, at?: MessageId) => void;
  readonly onNew: () => void;
  readonly onDelete: (c: Conversation) => void;
  readonly onRetry: () => void;
}

const SEARCH_DELAY_MS = 150;
const titleOnly = (conversation: Conversation): ChatHit => ({ conversation, message: null, document: null });

export function HistoryDrawer({ open, conversations, loadError, currentId, hiddenIds, onClose, onOpen, onNew, onDelete, onRetry }: Props) {
  const ref = useModalDialog(open, onClose);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (open) setQuery("");
  }, [open]);
  const asked = query.trim();
  const [found, setFound] = useState<{ readonly query: string; readonly hits: readonly ChatHit[] } | null>(null);
  useEffect(() => {
    if (!open || !asked) return;
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      void api
        .searchChats(asked, stop.signal)
        .then((r) => setFound({ query: asked, hits: r.hits }))
        .catch(() => {
          // Without the server, the titles already loaded are what can be searched.
          if (!stop.signal.aborted) setFound({ query: asked, hits: (conversations ?? []).filter((c) => matchesQuery(c.title, asked)).map(titleOnly) });
        });
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      stop.abort();
    };
  }, [open, asked]);
  const { older, hasOlder, state, showOlder } = useOlderPages(open, firstCursor(conversations ?? [], CHATS_PAGE, hiddenIds.size), (before) =>
    api.conversations(before).then((r) => ({ items: r.conversations, nextBefore: r.nextBefore })),
  );
  const listed = conversations && [...conversations, ...withoutShown(older, conversations).filter((c) => !hiddenIds.has(c.id))];
  const searched = found !== null && found.query === asked;
  // Titles match at once; what was said in the chats follows when the server has looked.
  const rows: readonly ChatHit[] | null = !asked
    ? (listed?.map(titleOnly) ?? null)
    : searched
      ? found.hits.filter((h) => !hiddenIds.has(h.conversation.id))
      : (conversations?.filter((c) => matchesQuery(c.title, asked)).map(titleOnly) ?? null);
  return (
    <dialog ref={ref} className="drawer" aria-label="Conversations">
      {open ? (
        <div className="history">
          <div className="history__head">
            <h2>Your chats</h2>
            <div style={{ display: "flex", gap: "var(--s-2)" }}>
              <button type="button" className="btn btn--primary" onClick={() => (onClose(), onNew())}>
                New chat
              </button>
              <button type="button" className="btn btn--quiet" onClick={onClose} aria-label="Close your chats">
                Close
              </button>
            </div>
          </div>
          {conversations && conversations.length > 0 ? (
            <div className="field" style={{ margin: "var(--s-3) var(--s-3) var(--s-1)" }}>
              <label htmlFor="history-search" className="sr-only">
                Search your chats
              </label>
              <input id="history-search" type="search" placeholder="Search your chats…" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" autoFocus />
            </div>
          ) : null}
          {loadError ? (
            <div className="turn__error" role="alert" style={{ margin: "var(--s-3)" }}>
              <p>{loadError}</p>
              <button type="button" className="btn" onClick={onRetry}>
                Retry
              </button>
            </div>
          ) : conversations === null || rows === null ? null : conversations.length === 0 ? (
            <p style={{ padding: "var(--s-4)", color: "var(--ink-2)", margin: 0 }}>
              No chats yet. Send a message and it's saved here automatically, on this PC. Press <kbd>{modKey}</kbd>+<kbd>B</kbd> to open or close this list.
            </p>
          ) : rows.length === 0 && !searched ? (
            <p style={{ padding: "var(--s-4)", color: "var(--ink-2)", margin: 0 }}>Searching…</p>
          ) : rows.length === 0 ? (
            <div style={{ padding: "var(--s-4)", color: "var(--ink-2)", display: "grid", gap: "var(--s-2)", justifyItems: "start" }}>
              <p style={{ margin: 0 }}>No chat has all of these words: “{asked}”.</p>
              <button type="button" className="btn" onClick={() => setQuery("")}>
                Clear search
              </button>
            </div>
          ) : (
            <ul className="history__list">
              {rows.map(({ conversation: c, message, document }) => (
                <li key={c.id} className="history__row" aria-current={c.id === currentId ? "page" : undefined}>
                  <button type="button" className="history__open" onClick={() => (onClose(), onOpen(c.id, message?.id))}>
                    <span className="history__title" title={c.title}>
                      {c.title}
                    </span>
                    {document ? <span className="history__snippet">📄 {document}</span> : null}
                    {message ? (
                      <span className="history__snippet">
                        {message.role === "user" ? "You: " : ""}
                        {message.snippet.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}
                      </span>
                    ) : null}
                    <time className="history__time" dateTime={message?.createdAt ?? c.updatedAt}>
                      {formatRelative(message?.createdAt ?? c.updatedAt)}
                    </time>
                  </button>
                  <button type="button" className="btn btn--quiet icon-btn" aria-label={`Delete “${c.title}”`} title="Delete this chat (you can undo)" onClick={() => onDelete(c)}>
                    <span aria-hidden="true">🗑</span>
                  </button>
                </li>
              ))}
              {!asked && hasOlder ? <OlderButton what="chats" state={state} onClick={() => void showOlder()} /> : null}
              {searched && found.hits.length >= SEARCH_CHATS ? <li className="history__snippet">These are the best {SEARCH_CHATS} matches. Add a word to narrow them down.</li> : null}
            </ul>
          )}
        </div>
      ) : null}
    </dialog>
  );
}
