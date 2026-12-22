import { useEffect, useId, useRef } from "react";
import type { ModelRef } from "@co/core";
import { modelOptionValue, parseModelOption } from "../lib/gear-train.ts";

interface Props {
  /** Installed chat models, in the order the model picker lists them. */
  readonly installed: readonly ModelRef[];
  /** The chat model: it plans the task, and runs every step when nothing is picked here. */
  readonly planner: ModelRef | null;
  readonly worker: ModelRef | null;
  readonly escalation: ModelRef | null;
  /** Open and scrolled into view: the user came here for this section. */
  readonly expanded?: boolean;
  readonly onChange: (next: { workerModel?: ModelRef | null; escalationModel?: ModelRef | null }) => void;
}

/**
 * Optional Gear Train roles for new tasks, collapsed by default. Unset (the default) keeps today's behaviour:
 * one model does everything.
 */
export function GearTrainPicker({ installed, planner, worker, escalation, expanded = false, onChange }: Props) {
  const id = useId();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!expanded || !ref.current) return;
    ref.current.open = true;
    ref.current.scrollIntoView({ block: "nearest" });
    ref.current.querySelector("summary")?.focus();
  }, [expanded]);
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
    <details ref={ref} className="receipt" open={worker !== null || escalation !== null ? true : undefined}>
      <summary>
        <span>Models for task steps</span>
        <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>
          {worker || escalation ? "On for new tasks" : "Off: one model does everything"}
        </span>
      </summary>
      <div className="receipt__body" style={{ display: "grid", gap: "var(--s-3)" }}>
        <p className="ledger__hint">
          {planner ? `${planner.model} still writes the plan. ` : ""}A smaller model can do the steps faster. If a step fails twice or gets stuck, the
          stronger model takes over.
        </p>
        {installed.length === 0 ? (
          <p className="ledger__hint">Download a model first.</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor={`${id}-worker`}>Model for each step</label>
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
              <label htmlFor={`${id}-escalation`}>Stronger model if a step fails</label>
              <select
                id={`${id}-escalation`}
                value={escalationStale ? "" : modelOptionValue(escalation)}
                onChange={(e) => onChange({ escalationModel: parseModelOption(e.target.value, installed) })}
              >
                <option value="">None: a failed step stops the task</option>
                {options}
              </select>
              {escalationStale ? <p className="ledger__hint">{escalation.model} isn't installed any more, so a failed step stops the task.</p> : null}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
