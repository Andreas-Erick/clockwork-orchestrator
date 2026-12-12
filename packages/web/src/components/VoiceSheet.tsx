import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { ProviderId, VoiceState } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useModalDialog } from "../lib/hooks.ts";
import { voiceReadiness } from "../lib/style-view.ts";

type ModelRef = { readonly provider: ProviderId; readonly model: string };

interface Props {
  readonly open: boolean;
  /** The chat model, used to describe the style. */
  readonly selection: ModelRef | null;
  readonly onClose: () => void;
}

const errorText = (err: unknown, fallback: string) => (err instanceof ApiError ? err.message : fallback);
const inputStyle = { background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" } as const;
const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;

/** The user's writing voice (ADR-0013): samples of their own writing, the measured style, and a description they own. */
export function VoiceSheet({ open, selection, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [state, setState] = useState<VoiceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [kind, setKind] = useState<"email" | "writing">("email");
  const [text, setText] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState<"add" | "describe" | "import" | "save" | null>(null);
  const [gmailConnected, setGmailConnected] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);

  const apply = useCallback((s: VoiceState) => {
    setState(s);
    setDescription(s.description);
  }, []);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    void api
      .voice()
      .then(apply)
      .catch((err: unknown) => setError(errorText(err, "Couldn't load your voice.")));
    void api
      .gmailStatus()
      .then((g) => setGmailConnected(g.state === "connected"))
      .catch(() => setGmailConnected(false));
  }, [open, apply]);

  const run = async (what: NonNullable<typeof busy>, work: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setBusy(what);
    setError(null);
    setNotice(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err, fallback));
    } finally {
      setBusy(null);
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(
      "add",
      async () => {
        apply(await api.addVoiceSample({ kind, text }));
        setText("");
      },
      "Couldn't add that sample.",
    );
  };

  const remove = async (id: string) => {
    if (armed !== id) {
      setArmed(id);
      window.setTimeout(() => setArmed((x) => (x === id ? null : x)), 4_000);
      return;
    }
    setArmed(null);
    try {
      await api.deleteVoiceSample(id);
      apply(await api.voice());
    } catch (err) {
      setError(errorText(err, "Couldn't delete that sample."));
    }
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="voice-title" style={{ inlineSize: "min(820px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="voice-title">Your voice</h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>
                Samples of your own writing, so replies and drafts in "My voice" sound like you. They stay in Clockwork's local database.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>

          {error ? (
            <div className="turn__error" role="alert">
              <p>{error}</p>
              <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          ) : null}
          {notice ? (
            <div className="notice notice--ok" role="status">
              <p>{notice}</p>
            </div>
          ) : null}

          {state ? (
            <p role="status" style={{ margin: 0 }}>
              {voiceReadiness(state)}
            </p>
          ) : (
            <p style={hint}>Loading…</p>
          )}

          {state?.rules.length ? (
            <details className="receipt" open>
              <summary>Measured from your writing</summary>
              <div className="receipt__body">
                <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }}>
                  {state.rules.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            </details>
          ) : null}

          {state?.samples.length ? (
            <div className="field">
              <label htmlFor="voice-description">How you write, in words (the model follows this; edit it freely)</label>
              <textarea id="voice-description" rows={5} value={description} onChange={(e) => setDescription(e.target.value)} style={inputStyle} placeholder="For example: Direct and warm. Short paragraphs. No filler. Signs off with 'Best,'." />
              <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null || description === state.description}
                  onClick={() => void run("save", async () => (apply(await api.setVoiceDescription(description)), setNotice("Saved.")), "Couldn't save the description.")}
                >
                  {busy === "save" ? "Saving…" : "Save description"}
                </button>
                <button
                  type="button"
                  className="btn btn--quiet"
                  disabled={busy !== null || !selection}
                  title={selection ? `Asks ${selection.model} to describe your samples' style. It replaces the text above, for you to edit.` : "Choose a chat model first."}
                  onClick={() =>
                    selection &&
                    void run("describe", async () => (apply(await api.describeVoice(selection)), setNotice("Described. Read it over and edit anything that isn't you.")), "Couldn't describe your style.")
                  }
                >
                  {busy === "describe" ? "Describing…" : "Describe my style for me"}
                </button>
              </div>
            </div>
          ) : null}

          <form onSubmit={add} style={{ display: "grid", gap: "var(--s-2)" }}>
            <div className="field">
              <label htmlFor="voice-sample">Add a sample: an email you sent, or a paragraph you wrote yourself</label>
              <textarea id="voice-sample" rows={6} value={text} onChange={(e) => setText(e.target.value)} style={inputStyle} />
            </div>
            <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "center" }}>
              <select aria-label="Kind of sample" value={kind} onChange={(e) => setKind(e.target.value === "writing" ? "writing" : "email")}>
                <option value="email">Email</option>
                <option value="writing">Other writing</option>
              </select>
              <button type="submit" className="btn btn--primary" disabled={busy !== null || text.trim().length < 40}>
                {busy === "add" ? "Adding…" : "Add sample"}
              </button>
              {gmailConnected ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy !== null}
                  title="Reads your 20 most recent sent emails and keeps only what you wrote (no quoted replies or signatures)."
                  onClick={() =>
                    void run(
                      "import",
                      async () => {
                        const r = await api.importVoiceFromGmail(20);
                        apply(r.state);
                        setNotice(`Added ${r.added} of your sent emails${r.skipped ? ` (${r.skipped} skipped: too short or already added)` : ""}.`);
                      },
                      "Couldn't import from Gmail.",
                    )
                  }
                >
                  {busy === "import" ? "Importing…" : "Import my recent sent emails"}
                </button>
              ) : (
                <span style={hint}>Connect Gmail (Project folders) to import your sent emails.</span>
              )}
            </div>
          </form>

          {state?.samples.length ? (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }} aria-label="Your samples">
              {state.samples.map((s) => (
                <li key={s.id} className="engine__row">
                  <span className="engine__name" style={{ overflowWrap: "anywhere" }}>
                    {s.text.replace(/\s+/g, " ").slice(0, 90)}
                    {s.text.length > 90 ? "…" : ""}
                  </span>
                  <span className="engine__state">
                    {s.kind === "email" ? "email" : "writing"}
                    {s.source === "gmail" ? " · from Gmail" : ""}
                  </span>
                  <button
                    type="button"
                    className={armed === s.id ? "btn btn--danger" : "btn btn--quiet"}
                    aria-label={armed === s.id ? "Confirm deleting this sample" : "Delete this sample"}
                    onClick={() => void remove(s.id)}
                  >
                    {armed === s.id ? "Confirm delete" : "Delete"}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}
