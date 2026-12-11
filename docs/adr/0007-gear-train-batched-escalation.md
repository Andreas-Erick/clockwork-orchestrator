# ADR-0007: Gear Train: a fast worker, with failed steps escalated in one batch

Status: Accepted · Date: 2026-12-11

## Context

One model used to plan and run every step of a delegated task. A large
model wastes time on trivial `fs_read` steps; a small model plans and
recovers badly. Cascades and routers are the established fix (FrugalGPT,
RouteLLM, AutoMix; per-step escalation in R2V, arXiv 2605.16604). On a
24 GB GPU only one useful model is resident at a time, and a swap costs
4–9 s, so escalating per token or per call is not affordable.

## Options considered

1. **One model for everything.** Status quo; no recovery path.
2. **Escalate each failing step immediately.** One swap per failure,
   and the worker swaps back in after each one.
3. **Run every step on the worker; defer failures and their dependants;
   run all deferred steps on the escalation model in one batch.** Chosen.
4. **Hint mode** (the large model writes a short hint, the worker
   retries). Costs a swap in both directions; left for the Bench to
   prove first.

## Decision

`Task.roles = { worker?, escalation? }`; the task's own model plans.
A step is deferred when it fails its deterministic check twice,
reports `blocked`, repeats the same tool call three times, sends
malformed tool calls repeatedly, hits the iteration or token cap, or,
for steps without a check, when its confidence is below the model's
**calibrated** threshold (the Regulator, measured from check outcomes;
never a guessed number). Steps that depend on a deferred step are
deferred too. After the worker phase, the escalation model runs every
deferred step in plan order.

Plans may carry `dependsOn`. Without it a step depends on every earlier
step (the safe default). Read-only steps whose dependencies are done may
share the engine up to its slot count (llama.cpp `-np`, Ollama
`OLLAMA_NUM_PARALLEL`), capped by the KV caches that fit in free VRAM.
Mutating steps always run alone and in order.

## Consequences

- At most one model swap per task for escalation, by construction (a
  test asserts every worker call precedes the first escalation call).
- Without an escalation model, behaviour is unchanged: a failure fails
  the run.
- Confidence is only a secondary trigger and only for unchecked steps;
  the deterministic check stays the authority.
- Escalated steps are marked in the run ledger, the task summary and
  the 3D hall, with the reason.
