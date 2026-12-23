import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { skillSize, skillText, skillTokens, type Skill, type SkillFolder, type SkillPreview, type WriteSkillBody } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { readSkillFolder, sizeNote } from "../lib/skill-view.ts";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

interface Props {
  readonly open: boolean;
  /** Null until they are loaded. */
  readonly skills: readonly Skill[] | null;
  readonly activeId: string | null;
  readonly onUse: (id: string | null) => void;
  readonly onChanged: () => Promise<void>;
  readonly onClose: () => void;
}

type View =
  | { readonly kind: "list" }
  | { readonly kind: "write"; readonly id: string | null; readonly draft: WriteSkillBody }
  | { readonly kind: "import"; readonly source: SkillFolder; readonly preview: SkillPreview; readonly include: ReadonlySet<string> };

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;
const row = { display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "center" } as const;
const EMPTY: WriteSkillBody = { name: "", description: "", body: "" };
const COLOR = { ok: "var(--ink-2)", warn: "var(--warn)", danger: "var(--danger)" } as const;

function Size({ tokens }: { readonly tokens: number }) {
  const note = sizeNote(tokens);
  return <p style={{ ...hint, color: COLOR[note.tone] }}>{note.text}</p>;
}

/** Skills (ADR-0032): reusable instructions. An imported one is shown in full before it is kept. */
export function SkillsSheet({ open, skills, activeId, onUse, onChanged, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [view, setView] = useState<View>({ kind: "list" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const { armed, arm, disarm, confirmable } = useArmed();

  useEffect(() => {
    if (folderRef.current) folderRef.current.webkitdirectory = true;
  }, [open, view.kind]);

  const run = async (action: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : failure);
    } finally {
      setBusy(false);
    }
  };
  const back = () => {
    setError(null);
    setView({ kind: "list" });
  };

  const pickFolder = (e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (files.length === 0) return;
    void run(async () => {
      const source = await readSkillFolder(files);
      if (!source) return setError("There is no SKILL.md in that folder. Choose the folder that holds it.");
      const preview = await api.previewSkill(source);
      setView({ kind: "import", source, preview, include: new Set(preview.links.filter((l) => l.included).map((l) => l.path)) });
    }, "Couldn't read that folder.");
  };

  const saveImport = (v: Extract<View, { kind: "import" }>) =>
    run(async () => {
      await api.importSkill({ source: v.source, include: [...v.include], ...(v.preview.replaces ? { replaces: v.preview.replaces.id } : {}) });
      await onChanged();
      back();
    }, "Couldn't add the skill.");
  const saveWritten = (v: Extract<View, { kind: "write" }>) =>
    run(async () => {
      await (v.id ? api.updateSkill(v.id, v.draft) : api.writeSkill(v.draft));
      await onChanged();
      back();
    }, "Couldn't save the skill.");
  const remove = (skill: Skill) => {
    if (!confirmable(skill.id)) return arm(skill.id);
    disarm();
    void run(async () => {
      await api.removeSkill(skill.id);
      await onChanged();
    }, "Couldn't remove the skill.");
  };

  const included = view.kind === "import" ? view.preview.links.filter((l) => view.include.has(l.path)) : [];
  const tokens =
    view.kind === "import" ? skillTokens(view.preview.body, included) : view.kind === "write" ? skillTokens(view.draft.body, skills?.find((s) => s.id === view.id)?.files ?? []) : 0;
  const tooLong = skillSize(tokens) === "too_long";

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="skills-title" style={{ inlineSize: "min(820px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="skills-title">{view.kind === "list" ? "Skills" : view.kind === "import" ? `Add “${view.preview.name}”` : view.id ? "Edit skill" : "Write a skill"}</h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>Instructions you can switch on in a chat, for work you want done a certain way. The AI only reads them. Scripts in a skill are never run.</p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>

          <div className="panel__body" style={{ display: "grid", gap: "var(--s-3)" }}>
            {view.kind === "list" ? (
              <>
                <div style={row}>
                  <button type="button" className="btn btn--primary" disabled={busy} onClick={() => folderRef.current?.click()}>
                    Add from a folder…
                  </button>
                  <input ref={folderRef} type="file" className="sr-only" tabIndex={-1} aria-label="Folder with a SKILL.md" onChange={pickFolder} />
                  <button type="button" className="btn" disabled={busy} onClick={() => setView({ kind: "write", id: null, draft: EMPTY })}>
                    Write one
                  </button>
                </div>
                {skills === null ? (
                  <p style={hint} role="status">
                    Loading your skills…
                  </p>
                ) : skills.length === 0 ? (
                  <p style={hint}>No skills yet. Add a folder with a SKILL.md file in it, or write your own instructions.</p>
                ) : (
                  <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-4)" }}>
                    {skills.map((s) => (
                      <li key={s.id} style={{ display: "grid", gap: "var(--s-2)", minInlineSize: 0 }}>
                        <div style={{ overflowWrap: "anywhere" }}>
                          <strong>{s.name}</strong> <span style={hint}>· {s.source === "imported" ? "from a folder" : "written by you"}</span>
                          <p style={hint}>{s.description}</p>
                        </div>
                        <details className="receipt">
                          <summary>
                            <span>Read the instructions</span>
                          </summary>
                          <div className="receipt__body">
                            <Size tokens={s.tokens} />
                            {s.license ? <p style={hint}>Licence: {s.license}</p> : null}
                            <pre className="gate__diff gate__diff--prose">{skillText(s.body, s.files)}</pre>
                          </div>
                        </details>
                        <div style={row}>
                          <button type="button" className="btn" aria-pressed={activeId === s.id} onClick={() => onUse(activeId === s.id ? null : s.id)}>
                            {activeId === s.id ? "Turn off in this chat" : "Use in this chat"}
                          </button>
                          <button type="button" className="btn btn--quiet" aria-label={`Edit ${s.name}`} onClick={() => setView({ kind: "write", id: s.id, draft: { name: s.name, description: s.description, body: s.body } })}>
                            Edit
                          </button>
                          <button type="button" className={armed === s.id ? "btn btn--danger" : "btn btn--quiet"} aria-label={armed === s.id ? `Confirm: remove ${s.name}` : `Remove ${s.name}`} disabled={busy} onClick={() => remove(s)}>
                            <TwoStepLabel armed={armed === s.id} idle="Remove" confirm="Confirm remove" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                <p style={hint}>To see whether a skill helps, open Menu, Compare and test models, Which model writes best? There, choose Compare app versions and pick the skill on one side.</p>
              </>
            ) : null}

            {view.kind === "write" ? (
              <>
                <div className="field">
                  <label htmlFor="skill-name">Name</label>
                  <input id="skill-name" data-autofocus value={view.draft.name} maxLength={64} onChange={(e) => setView({ ...view, draft: { ...view.draft, name: e.target.value } })} />
                  <label htmlFor="skill-description">What it is for</label>
                  <input id="skill-description" value={view.draft.description} maxLength={1024} onChange={(e) => setView({ ...view, draft: { ...view.draft, description: e.target.value } })} />
                  <label htmlFor="skill-body">Instructions</label>
                  <textarea id="skill-body" rows={12} value={view.draft.body} placeholder="Say how the work should be done, step by step. A few clear rules work better than many." onChange={(e) => setView({ ...view, draft: { ...view.draft, body: e.target.value } })} />
                </div>
                <Size tokens={tokens} />
                <div style={row}>
                  <button type="button" className="btn btn--primary" disabled={busy || tooLong || !view.draft.name.trim() || !view.draft.description.trim() || !view.draft.body.trim()} onClick={() => void saveWritten(view)}>
                    Save skill
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={back}>
                    Cancel
                  </button>
                </div>
              </>
            ) : null}

            {view.kind === "import" ? (
              <>
                <p style={{ margin: 0, overflowWrap: "anywhere" }}>{view.preview.description}</p>
                <p style={hint}>Read the text below before you add it. A skill can steer answers in ways its description doesn't mention.</p>
                {view.preview.license ? <p style={hint}>Licence: {view.preview.license}</p> : null}
                {view.preview.allowedTools ? <p style={{ ...hint, overflowWrap: "anywhere" }}>It asks for these tools: {view.preview.allowedTools}. Clockwork doesn't grant them.</p> : null}
                {view.preview.warnings.map((w) => (
                  <p key={w} style={{ ...hint, overflowWrap: "anywhere" }}>
                    {w}
                  </p>
                ))}
                {view.preview.unsupported.length ? (
                  <div className="notice" role="note">
                    <div style={{ minInlineSize: 0 }}>
                      <strong>Parts of this skill probably won't work here</strong>
                      <p>Chat can't open or save files, browse the web or run commands. These lines seem to need that:</p>
                      <ul className="gate__list">
                        {view.preview.unsupported.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                ) : null}
                {view.preview.links.length ? (
                  <fieldset className="gate__checks">
                    <legend>Files it links to. Tick the ones to include</legend>
                    {view.preview.links.map((l) => (
                      <label key={l.path} className="toggle toggle--block">
                        <input
                          type="checkbox"
                          checked={view.include.has(l.path)}
                          onChange={(e) => {
                            const include = new Set(view.include);
                            if (e.target.checked) include.add(l.path);
                            else include.delete(l.path);
                            setView({ ...view, include });
                          }}
                        />
                        <span style={{ overflowWrap: "anywhere" }}>
                          {l.path} · about {skillTokens(l.text, []).toLocaleString("en-US")} tokens
                        </span>
                      </label>
                    ))}
                  </fieldset>
                ) : null}
                <Size tokens={tokens} />
                {view.preview.replaces ? (
                  <div>
                    <strong>{view.preview.replaces.diff ? "What changes in the one you have" : "The instructions are the same as in the one you have"}</strong>
                    {view.preview.replaces.diff ? <pre className="gate__diff gate__diff--prose">{view.preview.replaces.diff}</pre> : null}
                  </div>
                ) : null}
                <div>
                  <strong>Everything the AI will read</strong>
                  <pre className="gate__diff gate__diff--prose">{skillText(view.preview.body, included)}</pre>
                </div>
                <div style={row}>
                  <button type="button" className="btn btn--primary" disabled={busy || tooLong} onClick={() => void saveImport(view)}>
                    {view.preview.replaces ? "Replace skill" : "Add skill"}
                  </button>
                  <button type="button" className="btn btn--quiet" onClick={back}>
                    Cancel
                  </button>
                </div>
              </>
            ) : null}

            {error ? (
              <p role="alert" style={{ ...hint, color: "var(--danger)", overflowWrap: "anywhere" }}>
                {error}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
