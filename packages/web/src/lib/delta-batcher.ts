/**
 * Coalesces streamed text/thinking deltas into one apply per animation frame.
 * Local engines stream 50-150 tokens/s; applying each token as its own React commit re-renders the thread at token
 * rate. Batching caps commits at the display rate. Callers flush() before handling any other stream event, so event
 * order is preserved, and once more when the stream ends.
 */
export interface DeltaBatcher {
  push(kind: "text" | "thinking", delta: string): void;
  flush(): void;
  /** Drops anything pending without applying it (the stream failed or the view went away). */
  discard(): void;
}

export function createDeltaBatcher(
  apply: (text: string, thinking: string) => void,
  schedule: (cb: () => void) => number = (cb) => requestAnimationFrame(cb),
  cancel: (id: number) => void = (id) => cancelAnimationFrame(id),
): DeltaBatcher {
  let text = "";
  let thinking = "";
  let frame = 0;
  const clearFrame = () => {
    if (frame) cancel(frame);
    frame = 0;
  };
  const flush = () => {
    clearFrame();
    if (!text && !thinking) return;
    const t = text;
    const th = thinking;
    text = "";
    thinking = "";
    apply(t, th);
  };
  return {
    push(kind, delta) {
      if (kind === "text") text += delta;
      else thinking += delta;
      if (!frame) frame = schedule(flush);
    },
    flush,
    discard() {
      clearFrame();
      text = "";
      thinking = "";
    },
  };
}
