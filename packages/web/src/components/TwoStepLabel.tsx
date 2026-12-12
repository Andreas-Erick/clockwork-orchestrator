/**
 * The label of a two-step button ("Delete" → "Confirm delete"). Both labels share one grid cell and the inactive one stays
 * invisible, so the button keeps the width of its longer label and the confirm click lands where the first one did.
 */
export function TwoStepLabel({ armed, idle, confirm }: { readonly armed: boolean; readonly idle: string; readonly confirm: string }) {
  return (
    <span className="btn__stack">
      <span aria-hidden={armed}>{idle}</span>
      <span aria-hidden={!armed}>{confirm}</span>
    </span>
  );
}
