/**
 * Browsers allow six connections to one server for all tabs together, and every live stream holds one. A hidden tab
 * gives its own back; the server sends the current state again when the tab is shown.
 */
export function whileVisible(subscribe: () => () => void): () => void {
  let stop: (() => void) | null = null;
  const sync = () => {
    if (document.hidden) {
      stop?.();
      stop = null;
    } else stop ??= subscribe();
  };
  sync();
  document.addEventListener("visibilitychange", sync);
  return () => {
    document.removeEventListener("visibilitychange", sync);
    stop?.();
  };
}
