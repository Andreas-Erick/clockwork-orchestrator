/**
 * How long a step may work. The clock stands still while the step waits for the user, so a request that is answered
 * after lunch still finds its run alive.
 */
export interface StepClock {
  /** Aborts when the working time is used up. */
  readonly signal: AbortSignal;
  pause(): void;
  resume(): void;
  stop(): void;
}

export function startStepClock(limitMs: number): StepClock {
  const ac = new AbortController();
  let left = limitMs;
  let since = 0;
  let timer: NodeJS.Timeout | null = null;
  const pause = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    left -= Date.now() - since;
  };
  const resume = () => {
    if (timer !== null || ac.signal.aborted) return;
    since = Date.now();
    timer = setTimeout(() => {
      timer = null;
      ac.abort();
    }, Math.max(0, left));
    timer.unref();
  };
  resume();
  return { signal: ac.signal, pause, resume, stop: pause };
}
