/** Shown where an action needs a model and none is chosen: the reason and the way to fix it, instead of a dead button. */
export function NeedsModel({ onGetModel }: { readonly onGetModel: () => void }) {
  return (
    <div className="notice" role="note">
      <p>You need an AI model for this.</p>
      <button type="button" className="btn btn--primary" onClick={onGetModel}>
        Choose a model
      </button>
    </div>
  );
}
