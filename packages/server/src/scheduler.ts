import { AppError, type ProviderId } from "@co/core";

interface QueuedJob {
  /** The model the job runs on (the `label` passed to enqueue). Same-model jobs may share a backend. */
  readonly model: string;
  readonly run: () => Promise<void>;
  readonly onPosition: (position: number) => void;
  readonly signal: AbortSignal;
  readonly reject: (err: unknown) => void;
  readonly onAbort: () => void;
}

/** What the scheduler tells a job when it starts: how long it waited for its backend (a receipt complication). */
export interface JobStart {
  readonly queueMs: number;
}

type ActiveJob = { readonly provider: ProviderId; readonly label: string; readonly startedAt: string };

export interface QueueSnapshot {
  readonly depth: number;
  /** The most recently started job still running, if any. */
  readonly active: ActiveJob | null;
}

const MIN_CONCURRENCY = 1;
const MAX_CONCURRENCY = 8;

function clampConcurrency(n: number): number {
  if (!Number.isFinite(n)) return MIN_CONCURRENCY;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(n)));
}

/**
 * The app owns scheduling (research 4.3): one FIFO per backend with a fixed concurrency (1 by default), so one
 * engine never runs two requests at once, and the UI can show queue position and model-swap cost.
 * The queue is keyed per backend, not per GPU: two different engines (say Ollama and llama.cpp) can still
 * share the GPU at the same time. See docs/adr/0005-app-owned-engine-scheduler.md for why that trade-off is accepted.
 *
 * A backend may be given more slots (`setConcurrency`, e.g. llama.cpp `-np 2`). Extra slots are only shared by
 * jobs on the model already running: a job for a different model waits until the backend drains, because it
 * would force a model swap. The queue stays strict FIFO, so a waiting different-model job is never starved by a
 * stream of same-model jobs behind it.
 */
export class EngineScheduler {
  readonly #defaultConcurrency: number;
  readonly #concurrencyByProvider = new Map<ProviderId, number>();
  readonly #queues = new Map<ProviderId, QueuedJob[]>();
  readonly #running = new Map<ProviderId, { count: number; model: string }>();
  readonly #active: ActiveJob[] = [];
  readonly #listeners = new Set<() => void>();

  constructor(concurrency = 1) {
    this.#defaultConcurrency = clampConcurrency(concurrency);
  }

  /** How many same-model jobs may run at once on `provider`. */
  concurrency(provider: ProviderId): number {
    return this.#concurrencyByProvider.get(provider) ?? this.#defaultConcurrency;
  }

  /** Sets the slot count for one backend, clamped to 1..8. Takes effect for jobs not yet started. */
  setConcurrency(provider: ProviderId, n: number): void {
    this.#concurrencyByProvider.set(provider, clampConcurrency(n));
    this.#pump(provider);
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  snapshot(): QueueSnapshot {
    let depth = 0;
    for (const q of this.#queues.values()) depth += q.length;
    return { depth, active: this.#active.at(-1) ?? null };
  }

  /**
   * Runs `job` when the backend is free. Rejects with `aborted` if `signal` fires while still queued.
   * `label` is the model the job uses: it decides which jobs may share extra slots.
   */
  enqueue<T>(
    provider: ProviderId,
    label: string,
    job: (start: JobStart) => Promise<T>,
    options: { signal: AbortSignal; onPosition?: (position: number) => void },
  ): Promise<T> {
    if (options.signal.aborted) return Promise.reject(new AppError("aborted", "Cancelled before it started"));
    return new Promise<T>((resolve, reject) => {
      const queue = this.#queues.get(provider) ?? [];
      this.#queues.set(provider, queue);
      const enqueuedAt = performance.now();
      const entry: QueuedJob = {
        model: label,
        signal: options.signal,
        onPosition: options.onPosition ?? (() => undefined),
        reject,
        onAbort: () => {
          const idx = queue.indexOf(entry);
          if (idx < 0) return;
          queue.splice(idx, 1);
          reject(new AppError("aborted", "Cancelled while waiting in the queue"));
          this.#announcePositions(provider);
          this.#emit();
          // The head may have been the different-model job blocking same-model jobs behind it.
          this.#pump(provider);
        },
        run: async () => {
          options.signal.removeEventListener("abort", entry.onAbort);
          const active: ActiveJob = { provider, label, startedAt: new Date().toISOString() };
          this.#active.push(active);
          this.#emit();
          try {
            resolve(await job({ queueMs: Math.max(0, performance.now() - enqueuedAt) }));
          } catch (err) {
            reject(err);
          } finally {
            const idx = this.#active.indexOf(active);
            if (idx >= 0) this.#active.splice(idx, 1);
          }
        },
      };
      options.signal.addEventListener("abort", entry.onAbort, { once: true });
      queue.push(entry);
      this.#announcePositions(provider);
      this.#emit();
      this.#pump(provider);
    });
  }

  #announcePositions(provider: ProviderId): void {
    const queue = this.#queues.get(provider) ?? [];
    queue.forEach((job, i) => job.onPosition(i + 1));
  }

  #canStart(provider: ProviderId, next: QueuedJob): boolean {
    const running = this.#running.get(provider);
    if (!running || running.count === 0) return true;
    return running.model === next.model && running.count < this.concurrency(provider);
  }

  #pump(provider: ProviderId): void {
    const queue = this.#queues.get(provider) ?? [];
    let started = false;
    while (queue.length > 0) {
      const next = queue[0];
      if (!next || !this.#canStart(provider, next)) break;
      queue.shift();
      started = true;
      const running = this.#running.get(provider);
      this.#running.set(provider, { count: (running?.count ?? 0) + 1, model: next.model });
      void next.run().finally(() => {
        const r = this.#running.get(provider);
        if (r) this.#running.set(provider, { count: Math.max(0, r.count - 1), model: r.model });
        this.#emit();
        this.#pump(provider);
      });
    }
    if (started) this.#announcePositions(provider);
  }

  #emit(): void {
    for (const l of this.#listeners) l();
  }
}
