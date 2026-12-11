import { useId } from "react";
import type { ModelRef } from "@co/core";
import { modelOptionValue, parseModelOption } from "../lib/gear-train.ts";

interface Props {
  /** Installed chat models, in the order the model picker lists them. */
  readonly installed: readonly ModelRef[];
  /** The chat model: it plans the task, and runs every step when nothing is picked here. */
  readonly planner: ModelRef | null;
  readonly worker: ModelRef | null;
  readonly escalation: ModelRef | null;
  readonly onChange: (next: { workerModel?: ModelRef | null; escalationModel?: ModelRef | null }) => void;
}

/**
 * Optional Gear Train roles for new tasks, collapsed by default. Unset (the default) keeps today's behaviour:
 * one model does everything.
 */
export function GearTrainPicker({ installed, planner, worker, escalation, onChange }: Props) {
  const id = useId();
  const workerStale = worker !== null && !installed.some((m) => modelOptionValue(m) === modelOptionValue(worker));
  const escalationStale = escalation !== null && !installed.some((m) => modelOptionValue(m) === modelOptionValue(escalation));
  const sameAsPlanner = (m: ModelRef) => planner !== null && modelOptionValue(m) === modelOptionValue(planner);
  const options = installed.map((m) => (
    <option key={modelOptionValue(m)} value={modelOptionValue(m)}>
      {m.model}
      {sameAsPlanner(m) ? " (chat model)" : ""}
    </option>
  ));

  return (
    <details className="receipt" open={worker !== null || escalation !== null ? true : undefined}>
      <summary>
        <span>Use a faster model for steps</span>
        <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>
          {worker || escalation ? "On for new tasks" : "Off: one model does everything"}
        </span>
      </summary>
      <div className="receipt__body" style={{ display: "grid", gap: "var(--s-3)" }}>
        <p className="ledger__hint">
          {planner ? `${planner.model} still writes the plan. ` : ""}Steps run on the worker. Steps that fail their check twice, report
          they're blocked, go in circles or score low confidence move to the escalation model, all together so it loads only once.
        </p>
        {installed.length === 0 ? (
          <p className="ledger__hint">Download a model first.</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor={`${id}-worker`}>Worker model</label>
              <select
                id={`${id}-worker`}
                value={workerStale ? "" : modelOptionValue(worker)}
                onChange={(e) => onChange({ workerModel: parseModelOption(e.target.value, installed) })}
              >
                <option value="">Same as the chat model</option>
                {options}
              </select>
              {workerStale ? <p className="ledger__hint">{worker.model} isn't installed any more, so the chat model runs the steps.</p> : null}
            </div>
            <div className="field">
              <label htmlFor={`${id}-escalation`}>Escalation model</label>
              <select
                id={`${id}-escalation`}
                value={escalationStale ? "" : modelOptionValue(escalation)}
                onChange={(e) => onChange({ escalationModel: parseModelOption(e.target.value, installed) })}
              >
                <option value="">None: a failed step stops the run</option>
                {options}
              </select>
              {escalationStale ? <p className="ledger__hint">{escalation.model} isn't installed any more, so there's no escalation.</p> : null}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
