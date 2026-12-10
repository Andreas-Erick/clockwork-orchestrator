# ADR-0005: The app, not the engine, owns request scheduling

Status: Accepted · Date: 2026-12-10

## Context

A 24 GB consumer GPU holds one large model or one small one, not both.
Engines queue requests internally, but that queue is invisible: the
user sees a stalled reply while a different model is swapped in.

## Options considered

1. **Rely on each engine's internal queue.** No queue position or swap
   estimate for the UI, and every engine behaves differently.
2. **Send requests in parallel.** Thrashes VRAM on a single GPU.
3. **One FIFO per backend in the app, concurrency 1.** Chosen.

## Decision

[`packages/server/src/scheduler.ts`](../../packages/server/src/scheduler.ts)
queues every chat, planner and worker request per `ProviderId`. The UI
shows queue position, the active job and a model-swap estimate based
on measured load times.

## Consequences

- No throughput gain from parallel requests, by design.
- The queue is keyed per backend, not per GPU: if two different
  engines (say Ollama and llama.cpp) run at once, they can still share
  the GPU. Keying on the GPU would need reliable cross-engine VRAM
  accounting, which the engines don't expose; the VRAM warning in the
  engine strip covers the common case instead.
