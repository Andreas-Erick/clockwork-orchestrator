import { useEffect, useRef, useState } from "react";

/** Re-renders every `intervalMs` while `active`, returning the current time. One timer per caller, cleaned up. */
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [active, intervalMs]);
  return now;
}

/** True only after `flag` has stayed true for `delayMs`: hides loaders for fast operations (<150 ms). */
export function useDelayedFlag(flag: boolean, delayMs = 150): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!flag) {
      setShown(false);
      return;
    }
    const id = window.setTimeout(() => setShown(true), delayMs);
    return () => window.clearTimeout(id);
  }, [flag, delayMs]);
  return shown;
}

/** Opens/closes a native <dialog> as a modal; the browser handles focus trapping, Escape and focus restore. */
export function useModalDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  // The dialog's "close" event fires asynchronously. When the app closes it (open -> false), that late
  // event must not call onClose, or it would also close whatever overlay was opened in the same click.
  const closedByApp = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      closedByApp.current = false;
      el.showModal();
    }
    if (!open && el.open) {
      closedByApp.current = true;
      el.close();
    }
  }, [open]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handleClose = () => {
      if (closedByApp.current) {
        closedByApp.current = false;
        return;
      }
      onClose(); // closed by the user: Escape or a backdrop click
    };
    const handleClick = (e: MouseEvent) => {
      if (e.target === el) el.close(); // click on the backdrop
    };
    el.addEventListener("close", handleClose);
    el.addEventListener("click", handleClick);
    return () => {
      el.removeEventListener("close", handleClose);
      el.removeEventListener("click", handleClick);
    };
  }, [onClose]);
  return ref;
}
