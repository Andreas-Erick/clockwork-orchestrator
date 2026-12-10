import type { Conversation, ConversationId } from "@co/core";
import { formatRelative, modKey } from "../lib/format.ts";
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
  return (
    <dialog ref={ref} className="drawer" aria-label="Conversations">
      {open ? (
        <div className="history">
          <div className="history__head">
            <h2>Conversations</h2>
            <button type="button" className="btn" onClick={() => (onClose(), onNew())} autoFocus>
              New conversation
            </button>
          </div>
          {loadError ? (
            <div className="turn__error" role="alert" style={{ margin: "var(--s-3)" }}>
              <p>{loadError}</p>
              <button type="button" className="btn" onClick={onRetry}>
                Retry
              </button>
            </div>
          ) : conversations === null ? null : conversations.length === 0 ? (
            <p style={{ padding: "var(--s-4)", color: "var(--ink-2)", margin: 0 }}>
              No conversations yet. Send a message and it will appear here. Press <kbd>{modKey}</kbd>+<kbd>B</kbd> to toggle this list.
            </p>
          ) : (
            <ul className="history__list">
              {conversations.map((c) => (
                <li key={c.id} className="history__row" aria-current={c.id === currentId ? "page" : undefined}>
                  <button type="button" className="history__open" onClick={() => (onClose(), onOpen(c.id))}>
                    <span className="history__title" title={c.title}>
                      {c.title}
                    </span>
                    <time className="history__time" dateTime={c.updatedAt}>
                      {formatRelative(c.updatedAt)}
                    </time>
                  </button>
                  <button type="button" className="btn btn--quiet icon-btn" aria-label={`Delete “${c.title}”`} title="Delete" onClick={() => onDelete(c)}>
                    ✕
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
