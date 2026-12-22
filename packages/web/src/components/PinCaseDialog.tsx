import { useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, api } from "../api/client.ts";
import { buildChatCase, defaultCaseTitle, suggestDraft, type AssertionDraft } from "../lib/bench-view.ts";
import { modKey } from "../lib/format.ts";
import { useModalDialog } from "../lib/hooks.ts";
import { AssertionFields } from "./AssertionFields.tsx";

export interface PinTarget {
  /** The user's message that produced the answer. */
  readonly prompt: string;
  readonly answer: string;
}

interface Props {
  readonly target: PinTarget | null;
  readonly onClose: () => void;
}

/** "Pin as test case": saves a chat answer's question with a check, so later runs can be graded against it. */
export function PinCaseDialog({ target, onClose }: Props) {
  const open = target !== null;
  const ref = useModalDialog(open, onClose);
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [drafts, setDrafts] = useState<AssertionDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setTitle(defaultCaseTitle(target.prompt));
    setPrompt(target.prompt);
    setDrafts([suggestDraft(target.answer)]);
    setError(null);
    setSaved(null);
    setSaving(false);
  }, [target]);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    const built = buildChatCase({ title, prompt, drafts, source: "pinned_chat" });
    if (!built.ok) return setError(built.error);
    setSaving(true);
    setError(null);
    try {
      const res = await api.createGoldenCase(built.body);
      setSaved(res.case.title);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save the test question. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void save(e);
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="pin-case-title">
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <h2 id="pin-case-title">Save as a test question</h2>
            <button type="button" className="btn btn--quiet icon-btn" aria-label="Close" onClick={onClose}>
              ✕
            </button>
          </div>
          {saved !== null ? (
            <div className="notice notice--ok" role="status">
              <p>
                Saved “{saved}”. It runs with your other test questions under Menu, Compare and test models ({modKey}+Shift+G).
              </p>
              <button type="button" className="btn" autoFocus onClick={onClose}>
                Done
              </button>
            </div>
          ) : (
            <form className="bench-form" onSubmit={(e) => void save(e)} onKeyDown={onKeyDown}>
              <p className="panel-card__meta">Any model you test later gets this message and is graded by the check below. No model judges the answer.</p>
              <div className="field">
                <label htmlFor="pin-title">Name</label>
                <input id="pin-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="pin-prompt">Message sent to the model</label>
                <textarea id="pin-prompt" rows={3} value={prompt} maxLength={20_000} onChange={(e) => setPrompt(e.target.value)} />
              </div>
              <AssertionFields idPrefix="pin-check" drafts={drafts} onChange={setDrafts} />
              {error ? (
                <p className="field__error" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="bench-form__actions">
                <button type="button" className="btn btn--quiet" onClick={onClose}>
                  Cancel
                </button>
                <button type="submit" className="btn btn--primary" disabled={saving}>
                  {saving ? "Saving…" : "Save question"}
                </button>
              </div>
            </form>
          )}
        </div>
      ) : null}
    </dialog>
  );
}
