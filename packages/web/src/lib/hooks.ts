import { useCallback, useEffect, useRef, useState } from "react";
import { canConfirm } from "./two-step.ts";

/**
 * The armed step of a two-step button: `arm(key)` shows the confirm state for `ms`, then it lapses. One timer per caller,
 * restarted on every arm and cleared on disarm and unmount, so an old timer never cancels a fresh confirm step.
 * `confirmable(key)` is true only for a deliberate second click, never the second half of a double-click.
 */
export function useArmed(ms = 4_000) {
  const [armed, setArmed] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const armedAt = useRef(0);
  const disarm = useCallback(() => {
    window.clearTimeout(timer.current);
    setArmed(null);
  }, []);
  const arm = useCallback(
    (key: string) => {
      window.clearTimeout(timer.current);
      armedAt.current = performance.now();
      setArmed(key);
      timer.current = window.setTimeout(() => setArmed(null), ms);
    },
    [ms],
  );
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const confirmable = useCallback((key: string) => armed === key && canConfirm(armedAt.current, performance.now()), [armed]);
  return { armed, arm, disarm, confirmable } as const;
}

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
      // Start in the field the sheet is for, not on Close.
      el.querySelector<HTMLElement>("[data-autofocus]")?.focus();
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
