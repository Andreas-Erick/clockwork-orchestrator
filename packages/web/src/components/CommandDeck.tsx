import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useModalDialog } from "../lib/hooks.ts";

export interface Command {
  readonly id: string;
  readonly group: string;
  readonly title: string;
  readonly meta?: string;
  readonly keywords?: string;
  /** Small status tag after the title (e.g. a model's certificate), with a tooltip explaining it. */
  readonly badge?: { readonly label: string; readonly title: string; readonly tone: "ok" | "warn" | "danger" | "muted" };
  readonly run: () => void;
}

/**
 * Every word of the query must appear in the text (any order). Lower score = better:
 * a whole-phrase hit ranks first, then by where the first word appears. Null = no match.
 */
export function matchScore(query: string, text: string): number | null {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const t = text.toLowerCase();
  const phrase = t.indexOf(words.join(" "));
  if (phrase >= 0) return phrase;
  let first = Infinity;
  for (const w of words) {
    const i = t.indexOf(w);
    if (i < 0) return null;
    first = Math.min(first, i);
  }
  return 1000 + first;
}

interface Props {
  readonly open: boolean;
  readonly initialQuery: string;
  /** Show only one group (e.g. the model picker), with its own label. */
  readonly scope?:
    | {
        readonly group: string;
        readonly label: string;
        /** What to offer when the group has nothing in it at all (e.g. no models installed yet). */
        readonly empty?: { readonly message: string; readonly actionLabel: string; readonly run: () => void } | undefined;
      }
    | undefined;
  readonly commands: readonly Command[];
  readonly onClose: () => void;
}

export function CommandDeck({ open, initialQuery, scope, commands, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [query, setQuery] = useState(initialQuery);
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open) {
      setQuery(initialQuery);
      setActive(0);
    }
  }, [open, initialQuery]);

  const results = useMemo(() => {
    return commands
      .filter((c) => !scope || c.group === scope.group)
      .map((c) => ({ c, score: matchScore(query, `${c.title} ${c.keywords ?? ""} ${c.group}`) }))
      .filter((r): r is { c: Command; score: number } => r.score !== null)
      .sort((a, b) => a.score - b.score)
      .map((r) => r.c);
  }, [commands, query, scope]);

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const choose = (cmd: Command | undefined) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const last = results.length - 1;
    if (e.key === "ArrowDown") (e.preventDefault(), setActive((a) => (a >= last ? 0 : a + 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setActive((a) => (a <= 0 ? last : a - 1)));
    else if (e.key === "Home") (e.preventDefault(), setActive(0));
    else if (e.key === "End") (e.preventDefault(), setActive(last));
    else if (e.key === "Enter") (e.preventDefault(), choose(results[active]));
  };

  let lastGroup = "";
  return (
    <dialog ref={ref} className="sheet" aria-label={scope?.label ?? "Find"}>
      {open ? (
        <div className="deck">
          <input
            className="deck__input"
            role="combobox"
            aria-expanded="true"
            aria-controls="deck-list"
            aria-activedescendant={results[active] ? `deck-${results[active].id}` : undefined}
            aria-label={scope ? `Search: ${scope.label}` : "Search actions, models and chats"}
            placeholder={scope ? `${scope.label}…` : "Type an action, model or chat"}
            value={query}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
          <ul id="deck-list" role="listbox" className="deck__list" ref={listRef} aria-label="Results">
            {results.length === 0 ? (
              scope?.empty && query.trim() === "" ? (
                <li className="deck__empty">
                  {scope.empty.message}{" "}
                  <button
                    type="button"
                    className="btn btn--primary"
                    onClick={() => {
                      onClose();
                      scope.empty?.run();
                    }}
                  >
                    {scope.empty.actionLabel}
                  </button>
                </li>
              ) : query.trim() === "" ? (
                <li className="deck__empty">Nothing here yet.</li>
              ) : (
                <li className="deck__empty">Nothing matches “{query}”.</li>
              )
            ) : null}
            {results.map((cmd, i) => {
              const header = !scope && query.trim() === "" && cmd.group !== lastGroup ? cmd.group : null;
              lastGroup = cmd.group;
              return [
                header ? (
                  <li key={`g-${header}`} role="presentation" className="deck__group">
                    {header}
                  </li>
                ) : null,
                <li
                  key={cmd.id}
                  id={`deck-${cmd.id}`}
                  role="option"
                  aria-selected={i === active}
                  data-index={i}
                  className="deck__item"
                  onPointerMove={() => setActive(i)}
                  onClick={() => choose(cmd)}
                >
                  <span className="deck__item-title" title={cmd.title}>{cmd.title}</span>
                  {cmd.badge ? (
                    <span className={`pill deck__badge deck__badge--${cmd.badge.tone}`} title={cmd.badge.title}>
                      {cmd.badge.label}
                      <span className="sr-only">: {cmd.badge.title}</span>
                    </span>
                  ) : null}
                  {cmd.meta ? <span className="deck__item-meta num">{cmd.meta}</span> : null}
                </li>,
              ];
            })}
          </ul>
          <div className="deck__foot">
            <span>
              <kbd>↑</kbd> <kbd>↓</kbd> to move
            </span>
            <span>
              <kbd>Enter</kbd> to run
            </span>
            <button type="button" className="btn btn--quiet" style={{ marginInlineStart: "auto" }} onClick={onClose}>
              Close <kbd>Esc</kbd>
            </button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
