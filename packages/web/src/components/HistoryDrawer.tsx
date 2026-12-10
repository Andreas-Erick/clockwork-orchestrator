import { useEffect, useState } from "react";
import type { Conversation, ConversationId } from "@co/core";
import { formatRelative, modKey } from "../lib/format.ts";
import { matchesQuery } from "../lib/history-search.ts";
import { useModalDialog } from "../lib/hooks.ts";

interface Props {
  readonly open: boolean;
  readonly conversations: readonly Conversation[] | null;
  readonly loadError: string | null;
  readonly currentId: ConversationId | null;
  readonly onClose: () => void;
  readonly onOpen: (id: ConversationId) => void;
  readonly onNew: () => void;
  readonly onDelete: (c: Conversation) => void;
  readonly onRetry: () => void;
}

export function HistoryDrawer({ open, conversations, loadError, currentId, onClose, onOpen, onNew, onDelete, onRetry }: Props) {
  const ref = useModalDialog(open, onClose);
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (open) setQuery("");
  }, [open]);
  const shown = conversations?.filter((c) => matchesQuery(c.title, query)) ?? null;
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
            <div className="field" style={{ marginInline: "var(--s-3)" }}>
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
          ) : conversations === null || shown === null ? null : conversations.length === 0 ? (
            <p style={{ padding: "var(--s-4)", color: "var(--ink-2)", margin: 0 }}>
              No chats yet. Send a message and it's saved here automatically, on this PC. Press <kbd>{modKey}</kbd>+<kbd>B</kbd> to open or close this list.
            </p>
          ) : shown.length === 0 ? (
            <div style={{ padding: "var(--s-4)", color: "var(--ink-2)", display: "grid", gap: "var(--s-2)", justifyItems: "start" }}>
              <p style={{ margin: 0 }}>No chat titles match “{query.trim()}”.</p>
              <button type="button" className="btn" onClick={() => setQuery("")}>
                Clear search
              </button>
            </div>
          ) : (
            <ul className="history__list">
              {shown.map((c) => (
                <li key={c.id} className="history__row" aria-current={c.id === currentId ? "page" : undefined}>
                  <button type="button" className="history__open" onClick={() => (onClose(), onOpen(c.id))}>
                    <span className="history__title" title={c.title}>
                      {c.title}
                    </span>
                    <time className="history__time" dateTime={c.updatedAt}>
                      {formatRelative(c.updatedAt)}
                    </time>
                  </button>
                  <button type="button" className="btn btn--quiet icon-btn" aria-label={`Delete “${c.title}”`} title="Delete this chat (you can undo)" onClick={() => onDelete(c)}>
                    <span aria-hidden="true">🗑</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </dialog>
  );
}
