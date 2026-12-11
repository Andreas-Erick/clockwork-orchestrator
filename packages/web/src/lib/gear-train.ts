import type { ModelRef, ModelRoles, SubtaskState } from "@co/core";

/**
 * Pure rules for Gear Train runs (planner, worker and escalation models) as the web UI shows them:
 * the request body's roles, step labels, dependency notes and the run header's roles line.
 */

/** Typed registry: adding a step state is a compile error until it has an icon and a label. */
export const STEP_VIEW = {
  queued: { icon: "○", label: "Queued" },
  running: { icon: "●", label: "Running" },
  blocked_on_approval: { icon: "⚑", label: "Needs your approval" },
  deferred: { icon: "⇡", label: "Waiting for the bigger model" },
  succeeded: { icon: "✓", label: "Done" },
  failed: { icon: "✕", label: "Failed" },
  cancelled: { icon: "–", label: "Cancelled" },
  timed_out: { icon: "◷", label: "Timed out" },
} as const satisfies Record<SubtaskState, { icon: string; label: string }>;

export function stepView(state: SubtaskState): { readonly icon: string; readonly label: string } {
  return STEP_VIEW[state];
}

const sameRef = (a: ModelRef, b: ModelRef) => a.provider === b.provider && a.model === b.model;

/**
 * The `roles` to send with a new task, or undefined to send none (one model does everything, as before).
 * A role equal to the planner is dropped: it would change nothing. A role whose model is no longer installed
 * is dropped too, so a stale saved choice can't start a run that fails on its first step.
 */
export function buildTaskRoles(
  planner: ModelRef,
  picks: { readonly worker: ModelRef | null; readonly escalation: ModelRef | null },
  installed: readonly ModelRef[],
): ModelRoles | undefined {
  const usable = (ref: ModelRef | null): ModelRef | null =>
    ref && !sameRef(ref, planner) && installed.some((m) => sameRef(m, ref)) ? { provider: ref.provider, model: ref.model } : null;
  const worker = usable(picks.worker);
  const escalation = usable(picks.escalation);
  if (!worker && !escalation) return undefined;
  return { ...(worker ? { worker } : {}), ...(escalation ? { escalation } : {}) };
}

/** Value of a model <select> option, and its inverse. Provider ids never contain "|". */
export function modelOptionValue(ref: ModelRef | null): string {
  return ref ? `${ref.provider}|${ref.model}` : "";
}

export function parseModelOption(value: string, installed: readonly ModelRef[]): ModelRef | null {
  return installed.find((m) => modelOptionValue(m) === value) ?? null;
}

/**
 * "After step 1 and 3" when a step waits on something other than every earlier step; null when it is the
 * usual chain (step n waits for steps 1…n-1), which needs no note.
 */
export function dependencyNote(index: number, dependsOn: readonly number[]): string | null {
  const isChain = dependsOn.length === index && dependsOn.every((d, i) => d === i);
  if (isChain) return null;
  if (dependsOn.length === 0) return "Doesn't wait for other steps";
  const nums = [...dependsOn].sort((a, b) => a - b).map((d) => String(d + 1));
  const list = nums.length === 1 ? nums[0]! : `${nums.slice(0, -1).join(", ")} and ${nums[nums.length - 1]!}`;
  return `After step${nums.length === 1 ? "" : "s"} ${list}`;
}

/** "82% sure" from a 0–1 confidence. */
export function confidenceLabel(confidence: number): string {
  const pct = Math.round(Math.min(1, Math.max(0, confidence)) * 100);
  return `${pct}% sure`;
}

/** One line for the run header, e.g. "Steps on qwen3:4b · hard steps on qwen3:32b"; null when no roles are set. */
export function rolesSummary(roles: ModelRoles | null | undefined): string | null {
  if (!roles) return null;
  const parts: string[] = [];
  if (roles.worker) parts.push(`Steps on ${roles.worker.model}`);
  if (roles.escalation) parts.push(`hard steps on ${roles.escalation.model}`);
  if (parts.length === 0) return null;
  const line = parts.join(" · ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
