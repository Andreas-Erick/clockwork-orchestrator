import { useId, useRef, type ReactNode } from "react";

export interface HeaderMenuItem {
  readonly label: string;
  readonly hint: string;
  readonly run: () => void;
}

/** A labelled header button that opens a short list. The browser's popover handles Escape and clicks outside. */
export function HeaderMenu({ label, title, items }: { readonly label: ReactNode; readonly title: string; readonly items: readonly HeaderMenuItem[] }) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  /** Under the button, kept inside the window. */
  const place = () => {
    const menu = menuRef.current;
    const button = buttonRef.current?.getBoundingClientRect();
    if (!menu || !button) return;
    menu.style.top = `${button.bottom + 6}px`;
    menu.style.left = `${Math.max(8, Math.min(button.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  };

  return (
    <>
      <button ref={buttonRef} type="button" className="btn btn--quiet" popoverTarget={id} title={title}>
        {label}
        <span aria-hidden="true">▾</span>
      </button>
      <div
        ref={menuRef}
        id={id}
        popover="auto"
        className="header-menu"
        onToggle={(e) => {
          if (e.newState !== "open") return;
          place();
          menuRef.current?.querySelector("button")?.focus();
        }}
        onKeyDown={(e) => {
          // Escape closes the menu only; it must not also stop a reply that is being written.
          if (e.key === "Escape") e.stopPropagation();
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const all = [...e.currentTarget.querySelectorAll("button")];
          const at = all.indexOf(document.activeElement as HTMLButtonElement);
          all[(at + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
        }}
      >
        {items.map((item) => (
          <button
            key={item.label}
            type="button"
            className="header-menu__item"
            onClick={() => {
              menuRef.current?.hidePopover();
              item.run();
            }}
          >
            <strong>{item.label}</strong>
            <span>{item.hint}</span>
          </button>
        ))}
      </div>
    </>
  );
}
