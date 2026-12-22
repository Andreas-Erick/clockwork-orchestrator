import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { MAX_EDIT_TEXT, applyEdits, type ProviderId, type SuggestedEdit } from "@co/core";
import { ApiError, api, streamSuggestedEdits } from "../api/client.ts";
import { useModalDialog } from "../lib/hooks.ts";
import { changedParagraphs } from "../lib/lesson-view.ts";
import { NeedsModel } from "./NeedsModel.tsx";
import { EDIT_PRESETS, acceptedOf, segmentsOf, tally, type EditStatus } from "../lib/edit-view.ts";
import { decodeTextFile } from "../lib/typed-text.ts";

interface Props {
  readonly open: boolean;
  /** Text to start with, e.g. a finished research report. */
  readonly initialText?: string | undefined;
  readonly onGetModel: () => void;
  readonly selection: { readonly provider: ProviderId; readonly model: string } | null;
  readonly onClose: () => void;
}

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;
const TEXT_TYPES = ".txt,.md,.markdown,.tex,.pdf";

/** Suggested edits (ADR-0018): the model proposes small changes with reasons; you accept or reject each one. */
export function EditorSheet({ open, initialText, onGetModel, selection, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [instruction, setInstruction] = useState(EDIT_PRESETS[0]!.instruction);
  const [edits, setEdits] = useState<SuggestedEdit[] | null>(null);
  const [status, setStatus] = useState<ReadonlyMap<string, EditStatus>>(new Map());
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Off unless ticked: the text stays in this window otherwise. */
  const [remember, setRemember] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!open) abortRef.current?.abort();
  }, [open]);

  useEffect(() => {
    if (!open || !initialText) return;
    // Text already here may be the only copy, so it is never replaced.
    if (text.trim() && text !== initialText) return setError("There is already a text here. Copy or clear it first, then open the report again.");
    setText(initialText.slice(0, MAX_EDIT_TEXT));
    setFileName("report.md");
    // only opening the sheet with a text fills it in
  }, [open, initialText]);

  const reviewing = edits !== null;
  const counts = edits ? tally(edits, status) : null;

  const openFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    try {
      setBusy(`Opening ${file.name}…`);
      const content = file.name.toLowerCase().endsWith(".pdf") ? (await api.extractDocument(file)).text : decodeTextFile(new Uint8Array(await file.arrayBuffer()));
      if (content.length > MAX_EDIT_TEXT) setNote(`${file.name} is long: only the first ${MAX_EDIT_TEXT.toLocaleString("en-US")} characters were opened.`);
      setText(content.slice(0, MAX_EDIT_TEXT));
      setFileName(file.name.replace(/\.pdf$/i, ".txt"));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Couldn't open ${file.name}.`);
    } finally {
      setBusy(null);
    }
  };

  const suggest = async () => {
    if (!selection || busy) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy("Reading your text…");
    setError(null);
    setNote(null);
    setEdits([]);
    setStatus(new Map());
    try {
      await streamSuggestedEdits(
        { text, instruction, ...selection },
        (ev) => {
          if (ev.type === "progress") setBusy(ev.total > 1 ? `Suggesting edits · part ${Math.min(ev.done + 1, ev.total)} of ${ev.total}…` : "Suggesting edits…");
          else if (ev.type === "edits") setEdits((cur) => [...(cur ?? []), ...ev.edits]);
          else if (ev.type === "done")
            setNote(
              ev.count === 0
                ? "No changes suggested."
                : ev.dropped
                  ? `${ev.dropped} suggestion${ev.dropped === 1 ? "" : "s"} couldn't be matched to your text and ${ev.dropped === 1 ? "was" : "were"} left out.`
                  : null,
            );
          else if (ev.type === "error") setError(ev.message);
        },
        ac.signal,
      );
    } catch (err) {
      if (!ac.signal.aborted) setError(err instanceof ApiError ? err.message : "Suggesting edits failed.");
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setBusy(null);
    }
  };

  const setAll = (s: EditStatus) => setStatus(new Map((edits ?? []).map((e) => [e.id, s])));
  const decide = (id: string, s: EditStatus) => setStatus((cur) => new Map(cur).set(id, s));
  /** Applies the accepted edits and returns to the text, ready for another pass. */
  const finish = () => {
    if (!edits) return;
    abortRef.current?.abort();
    const accepted = acceptedOf(edits, status);
    const lesson = remember ? changedParagraphs(text, accepted) : null;
    if (lesson) void api.addEditLesson({ instruction, ...lesson }).catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Couldn't remember these changes."));
    setText(applyEdits(text, accepted));
    setNote(`${counts?.accepted ?? 0} change${counts?.accepted === 1 ? "" : "s"} applied.`);
    setEdits(null);
    setStatus(new Map());
  };

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName ?? "edited.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="editor-title" style={{ inlineSize: "min(920px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="editor-title">Edit text</h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>The AI suggests changes with a reason for each. Nothing changes until you accept it. The text isn't saved here, so copy or download it when you're done.</p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>

          <div className="panel__body" style={{ display: "grid", gap: "var(--s-3)" }}>
            {!reviewing ? (
              <>
                <div className="field">
                  <label htmlFor="editor-text">
                    Text{fileName ? ` · ${fileName}` : ""} <span style={hint}>({text.length.toLocaleString("en-US")} / {MAX_EDIT_TEXT.toLocaleString("en-US")} characters)</span>
                  </label>
                  <textarea id="editor-text" data-autofocus rows={14} value={text} readOnly={busy !== null} maxLength={MAX_EDIT_TEXT} onChange={(e) => setText(e.target.value)} placeholder="Paste your email, essay or paper here, or open a file." />
                </div>
                <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "center" }}>
                  <label className="btn btn--quiet">
                    Open a file…
                    <input type="file" accept={TEXT_TYPES} className="sr-only" onChange={(e) => void openFile(e)} />
                  </label>
                  <button type="button" className="btn btn--quiet" disabled={!text} onClick={() => void navigator.clipboard.writeText(text).then(() => setNote("Copied."), () => setError("Couldn't copy."))}>
                    Copy
                  </button>
                  <button type="button" className="btn btn--quiet" disabled={!text} onClick={download}>
                    Download
                  </button>
                </div>
                <div className="field">
                  <label htmlFor="editor-instruction">What to improve</label>
                  <span style={{ display: "flex", gap: "var(--s-1)", flexWrap: "wrap" }}>
                    {EDIT_PRESETS.map((p) => (
                      <button key={p.label} type="button" className="btn btn--quiet" aria-pressed={instruction === p.instruction} onClick={() => setInstruction(p.instruction)}>
                        {p.label}
                      </button>
                    ))}
                  </span>
                  <input id="editor-instruction" value={instruction} maxLength={1000} onChange={(e) => setInstruction(e.target.value)} />
                </div>
                {selection ? (
                  <div>
                    <button type="button" className="btn btn--primary" disabled={!text.trim() || instruction.trim().length < 3 || busy !== null} onClick={() => void suggest()}>
                      Suggest edits
                    </button>
                  </div>
                ) : (
                  <NeedsModel onGetModel={onGetModel} />
                )}
              </>
            ) : (
              <>
                <div style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "center" }}>
                  <span style={hint} role="status">
                    {counts ? `${edits.length} suggestion${edits.length === 1 ? "" : "s"} · ${counts.accepted} accepted · ${counts.rejected} rejected` : ""}
                  </span>
                  <button type="button" className="btn btn--quiet" disabled={!edits.length} onClick={() => setAll("accepted")}>
                    Accept all
                  </button>
                  <button type="button" className="btn btn--quiet" disabled={!edits.length} onClick={() => setAll("rejected")}>
                    Reject all
                  </button>
                  <label className="toggle" title="Keeps the changed paragraphs, before and after, on this computer as examples for later edits. See and delete them under Connections.">
                    <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                    Remember these changes
                  </label>
                  <button type="button" className="btn btn--primary" onClick={finish}>
                    {counts?.accepted ? `Apply ${counts.accepted} change${counts.accepted === 1 ? "" : "s"}` : "Back to the text"}
                  </button>
                </div>
                <div className="editor__review" aria-label="Text with suggested edits">
                  {segmentsOf(text, edits, status).map((seg, i) =>
                    seg.kind === "text" ? (
                      <span key={i}>{seg.text}</span>
                    ) : (
                      <span key={seg.edit.id} className="editor__edit" data-status={seg.status} title={seg.edit.reason}>
                        {seg.status !== "accepted" ? <del>{seg.edit.original}</del> : null}
                        {seg.status !== "rejected" ? <ins>{seg.edit.replace}</ins> : null}
                        {seg.status === "pending" ? (
                          <span className="editor__actions">
                            <button type="button" aria-label={`Accept: ${seg.edit.reason}`} title={`Accept: ${seg.edit.reason}`} onClick={() => decide(seg.edit.id, "accepted")}>
                              ✓
                            </button>
                            <button type="button" aria-label={`Reject: ${seg.edit.reason}`} title="Reject" onClick={() => decide(seg.edit.id, "rejected")}>
                              ✗
                            </button>
                          </span>
                        ) : (
                          <button type="button" className="editor__undo" title="Undo this choice" aria-label="Undo this choice" onClick={() => decide(seg.edit.id, "pending")}>
                            ↺
                          </button>
                        )}
                      </span>
                    ),
                  )}
                </div>
              </>
            )}

            {busy ? (
              <p style={hint} role="status">
                {busy}{" "}
                {reviewing ? (
                  <button type="button" className="btn btn--quiet" onClick={() => abortRef.current?.abort()}>
                    Stop
                  </button>
                ) : null}
              </p>
            ) : null}
            {note ? <p style={hint}>{note}</p> : null}
            {error ? (
              <p role="alert" style={{ ...hint, color: "var(--danger)" }}>
                {error}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
