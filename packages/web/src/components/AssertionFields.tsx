import { CHAT_ASSERTION_KINDS, EMPTY_DRAFT, draftNeedsValue, type AssertionDraft } from "../lib/bench-view.ts";

const MAX_CHECKS = 12;

interface Props {
  /** Unique per form, so labels point at the right inputs when two forms exist. */
  readonly idPrefix: string;
  readonly drafts: readonly AssertionDraft[];
  readonly onChange: (drafts: AssertionDraft[]) => void;
}

/** The checks a chat test case is graded by: one row per check, each a kind plus what it needs. */
export function AssertionFields({ idPrefix, drafts, onChange }: Props) {
  const update = (i: number, patch: Partial<AssertionDraft>) => onChange(drafts.map((d, j) => (j === i ? { ...d, ...patch } : d)));
  return (
    <fieldset className="bench-checks">
      <legend>The answer passes when it…</legend>
      {drafts.map((d, i) => {
        const id = `${idPrefix}-${i}`;
        const hint = CHAT_ASSERTION_KINDS.find((k) => k.kind === d.kind)?.hint;
        return (
          <div key={i} className="bench-check" role="group" aria-label={`Check ${i + 1}`}>
            <label className="sr-only" htmlFor={`${id}-kind`}>
              Check {i + 1} type
            </label>
            <select id={`${id}-kind`} value={d.kind} title={hint} onChange={(e) => update(i, { kind: CHAT_ASSERTION_KINDS.find((k) => k.kind === e.target.value)?.kind ?? d.kind })}>
              {CHAT_ASSERTION_KINDS.map((k) => (
                <option key={k.kind} value={k.kind}>
                  {k.label}
                </option>
              ))}
            </select>
            {draftNeedsValue(d.kind) ? (
              <>
                <label className="sr-only" htmlFor={`${id}-value`}>
                  {d.kind === "number_close" ? "Expected number" : d.kind === "regex" ? "Pattern" : "Text"}
                </label>
                <input
                  id={`${id}-value`}
                  className="bench-check__value"
                  value={d.value}
                  inputMode={d.kind === "number_close" ? "decimal" : undefined}
                  placeholder={d.kind === "number_close" ? "837" : d.kind === "regex" ? "\\bParis\\b" : "Paris"}
                  maxLength={400}
                  onChange={(e) => update(i, { value: e.target.value })}
                />
              </>
            ) : (
              <span className="bench-check__note">{hint}</span>
            )}
            {d.kind === "number_close" ? (
              <label className="bench-check__tol">
                ±
                <input
                  value={d.tolerance}
                  inputMode="decimal"
                  aria-label="Tolerance"
                  title="How far off the number may be. 0 means exactly."
                  onChange={(e) => update(i, { tolerance: e.target.value })}
                />
              </label>
            ) : null}
            {d.kind === "contains" || d.kind === "not_contains" ? (
              <label className="toggle">
                <input type="checkbox" checked={d.caseSensitive} onChange={(e) => update(i, { caseSensitive: e.target.checked })} />
                Exact case
              </label>
            ) : null}
            {drafts.length > 1 ? (
              <button
                type="button"
                className="btn btn--quiet icon-btn"
                aria-label={`Remove check ${i + 1}`}
                title="Remove this check"
                onClick={() => onChange(drafts.filter((_, j) => j !== i))}
              >
                ✕
              </button>
            ) : null}
          </div>
        );
      })}
      {drafts.length < MAX_CHECKS ? (
        <button type="button" className="btn btn--quiet" style={{ justifySelf: "start" }} onClick={() => onChange([...drafts, EMPTY_DRAFT])}>
          Add another check
        </button>
      ) : null}
    </fieldset>
  );
}
