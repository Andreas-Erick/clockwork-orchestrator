import { useState } from "react";
import type { IntelligenceReceipt, MessageId } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { claimSummary } from "../lib/claim-view.ts";

type ClaimCheck = NonNullable<IntelligenceReceipt["claimCheck"]>;

/** The receipt's statement check. The user's yes or no on a statement is kept, to calibrate the model's own answers. */
export function ClaimSection({ messageId, check }: { /** null for a research report, which isn't stored, so there is nothing to attach an answer to. */
  messageId: MessageId | null;
  check: ClaimCheck;
}) {
  const [answers, setAnswers] = useState<Readonly<Record<string, boolean>>>({});
  const [error, setError] = useState<string | null>(null);

  const answer = async (claim: string, supported: boolean) => {
    if (!messageId) return;
    setError(null);
    try {
      await api.claimVerdict({ messageId, claim, supported });
      setAnswers((a) => ({ ...a, [claim]: supported }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save your answer.");
    }
  };
  const list = (claims: ClaimCheck["claims"]) => (
    <ul className="gate__list">
      {claims.map((c) => (
        <li key={c.claim}>
          <div>{c.claim}</div>
          <details>
            <summary>
              Passage it was compared with{c.source !== null ? ` [${c.source}]` : ""}
              {c.page !== null ? `, page ${c.page}` : ""}
            </summary>
            <p>{c.passage}</p>
          </details>
          {messageId ? (
          <div role="group" aria-label="Does the passage support this statement?">
            <button type="button" className="btn btn--quiet" aria-pressed={answers[c.claim] === true} onClick={() => void answer(c.claim, true)}>
              It's supported
            </button>
            <button type="button" className="btn btn--quiet" aria-pressed={answers[c.claim] === false} onClick={() => void answer(c.claim, false)}>
              It isn't
            </button>
          </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
  const open = check.claims.filter((c) => !c.supported);
  const supported = check.claims.filter((c) => c.supported);
  return (
    <div className="receipt__section">
      <strong>Statement check:</strong> {claimSummary(check)}
      {open.length ? list(open) : null}
      {supported.length ? (
        <details>
          <summary>Statements that looked supported ({supported.length})</summary>
          {list(supported)}
        </details>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
