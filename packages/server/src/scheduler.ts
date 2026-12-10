import { AppError, type ProviderId } from "@co/core";

interface QueuedJob {
  readonly run: () => Promise<void>;
  readonly onPosition: (position: number) => void;
  readonly signal: AbortSignal;
  readonly reject: (err: unknown) => void;
  readonly onAbort: () => void;
}

export interface QueueSnapshot {
  readonly depth: number;
  readonly active: { readonly provider: ProviderId; readonly label: string; readonly startedAt: string } | null;
}

/**
 * The app owns scheduling (research 4.3): one FIFO per backend with a fixed concurrency (1 by default), so one
 * engine never runs two requests at once, and the UI can show queue position and model-swap cost.
 * The queue is keyed per backend, not per GPU: two different engines (say Ollama and llama.cpp) can still
 * share the GPU at the same time. See docs/adr/0005-app-owned-engine-scheduler.md for why that trade-off is accepted.
 */
export class EngineScheduler {
  readonly #concurrency: number;
  readonly #queues = new Map<ProviderId, QueuedJob[]>();
  readonly #running = new Map<ProviderId, number>();
  #active: QueueSnapshot["active"] = null;
  readonly #listeners = new Set<() => void>();

  constructor(concurrency = 1) {
    this.#concurrency = concurrency;
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  snapshot(): QueueSnapshot {
    let depth = 0;
    for (const q of this.#queues.values()) depth += q.length;
    return { depth, active: this.#active };
  }

  /** Runs `job` when the backend is free. Rejects with `aborted` if `signal` fires while still queued. */
  enqueue<T>(
    provider: ProviderId,
    label: string,
    job: () => Promise<T>,
    options: { signal: AbortSignal; onPosition?: (position: number) => void },
  ): Promise<T> {
    if (options.signal.aborted) return Promise.reject(new AppError("aborted", "Cancelled before it started"));
    return new Promise<T>((resolve, reject) => {
      const queue = this.#queues.get(provider) ?? [];
      this.#queues.set(provider, queue);
      const entry: QueuedJob = {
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
        },
        run: async () => {
          options.signal.removeEventListener("abort", entry.onAbort);
          this.#active = { provider, label, startedAt: new Date().toISOString() };
          this.#emit();
          try {
            resolve(await job());
          } catch (err) {
            reject(err);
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

  #pump(provider: ProviderId): void {
    const queue = this.#queues.get(provider) ?? [];
    while ((this.#running.get(provider) ?? 0) < this.#concurrency && queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      this.#running.set(provider, (this.#running.get(provider) ?? 0) + 1);
      this.#announcePositions(provider);
      void next.run().finally(() => {
        this.#running.set(provider, (this.#running.get(provider) ?? 1) - 1);
        if (this.#active?.provider === provider) this.#active = null;
        this.#emit();
        this.#pump(provider);
      });
    }
  }

  #emit(): void {
    for (const l of this.#listeners) l();
  }
}
