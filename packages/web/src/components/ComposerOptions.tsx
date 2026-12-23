import { useId, useRef } from "react";
import type { CognitiveEffort, Skill, Workspace } from "@co/core";
import { modKey } from "../lib/format.ts";

const EFFORT_OPTIONS: readonly { id: CognitiveEffort; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Picks the right speed for each question" },
  { id: "instant", label: "Instant", hint: "Fastest answers, no step-by-step thinking" },
  { id: "balanced", label: "Balanced", hint: "Thinks briefly before answering" },
  { id: "deep", label: "Deep", hint: "Thinks longest and double-checks math and code (slower)" },
];

interface Props {
  readonly mode: "chat" | "delegate";
  readonly onModeChange: (mode: "chat" | "delegate") => void;
  readonly effort: CognitiveEffort;
  readonly onEffortChange: (effort: CognitiveEffort) => void;
  readonly groundInWorkspace: boolean;
  readonly onGroundInWorkspaceChange: (on: boolean) => void;
  readonly writingMode: "normal" | "academic_ieee";
  readonly onWritingModeChange: (mode: "normal" | "academic_ieee") => void;
  readonly skills: readonly Skill[];
  readonly skill: Skill | null;
  readonly onSkillChange: (id: string | null) => void;
  readonly onOpenSkills: () => void;
  readonly webResearch: boolean;
  readonly onWebResearchChange: (on: boolean) => void;
  readonly workspaces: readonly Workspace[];
  readonly workspaceId: string | null;
  readonly onWorkspaceChange: (id: string) => void;
  readonly onOpenWorkspaces: () => void;
  readonly stepModel: string | null;
  readonly onOpenTaskModels: () => void;
  readonly onOpenSchedules: () => void;
}

/** Everything about a message beyond its text, behind one button. What is switched on shows as a tag beside it. */
export function ComposerOptions(props: Props) {
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const task = props.mode === "delegate";

  /** Imported skills are off with a sensitive folder; the server refuses them too. */
  const sensitive = props.groundInWorkspace && (props.workspaces.find((w) => w.id === props.workspaceId)?.sensitive ?? false);

  /** Above the button, kept inside the window. */
  const place = () => {
    const panel = panelRef.current;
    const button = buttonRef.current?.getBoundingClientRect();
    if (!panel || !button) return;
    panel.style.bottom = `${window.innerHeight - button.top + 6}px`;
    panel.style.left = `${Math.max(8, Math.min(button.left, window.innerWidth - panel.offsetWidth - 8))}px`;
    panel.style.maxHeight = `${button.top - 16}px`;
  };
  /** For buttons that open another screen. */
  const leave = (open: () => void) => () => {
    panelRef.current?.hidePopover();
    open();
  };

  const folderSelect = (
    <select aria-label="Folder to use" value={props.workspaceId ?? ""} onChange={(e) => props.onWorkspaceChange(e.target.value)}>
      {props.workspaces.map((w) => (
        <option key={w.id} value={w.id}>
          {w.name}
          {task && w.readOnly ? " (read-only)" : ""}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <button ref={buttonRef} type="button" className="btn btn--quiet" popoverTarget={id} title="Thinking time, your folder, writing style, or do it as a task">
        Options
        <span aria-hidden="true">▾</span>
      </button>
      <div
        ref={panelRef}
        id={id}
        popover="auto"
        role="group"
        aria-label="Message options"
        className="composer-options"
        onToggle={(e) => {
          if (e.newState !== "open") return;
          place();
          panelRef.current?.querySelector<HTMLElement>("input, button")?.focus();
        }}
        onKeyDown={(e) => {
          // Escape closes the options only; it must not also stop a reply that is being written.
          if (e.key === "Escape") e.stopPropagation();
        }}
      >
        <label className="composer-options__check">
          <input type="checkbox" checked={task} onChange={(e) => props.onModeChange(e.target.checked ? "delegate" : "chat")} />
          <span>
            <strong>Do this as a task</strong>
            <span>
              Plans the steps, works in a folder or your email, and asks before each change ({modKey}+Shift+D)
            </span>
          </span>
        </label>

        {task ? (
          <>
            <div className="composer-options__row">
              <span>Folder</span>
              {props.workspaces.length > 0 ? folderSelect : null}
              <button type="button" className="btn btn--quiet" onClick={leave(props.onOpenWorkspaces)}>
                {props.workspaces.length > 0 ? "Manage folders…" : "Choose a folder…"}
              </button>
            </div>
            <label className="composer-options__check">
              <input type="checkbox" checked={props.webResearch} onChange={(e) => props.onWebResearchChange(e.target.checked)} />
              <span>
                <strong>Allow web research</strong>
                <span>Papers, Wikipedia and web pages. Each search and page asks you first, showing what goes out</span>
              </span>
            </label>
            <div className="composer-options__row">
              <button type="button" className="btn btn--quiet" onClick={leave(props.onOpenSchedules)} title="Save this task to start on its own at a set time, for example every weekday at 08:00">
                Repeat on a schedule…
              </button>
              <button type="button" className="btn btn--quiet" onClick={leave(props.onOpenTaskModels)} title="Choose a faster model for task steps, and a bigger one for steps that fail">
                <span className="btn__label">{props.stepModel ? `Steps on ${props.stepModel}` : "Models for task steps…"}</span>
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="composer-options__row">
              <span>Thinking</span>
              <div className="mode-switch" role="group" aria-label="Thinking">
                {EFFORT_OPTIONS.map((opt) => (
                  <button key={opt.id} type="button" aria-pressed={props.effort === opt.id} onClick={() => props.onEffortChange(opt.id)} title={opt.hint}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {props.workspaces.length > 0 ? (
              <>
                <label className="composer-options__check">
                  <input type="checkbox" checked={props.groundInWorkspace} onChange={(e) => props.onGroundInWorkspaceChange(e.target.checked)} />
                  <span>
                    <strong>Use my folder</strong>
                    <span>Answers from your files, and says where each fact came from</span>
                  </span>
                </label>
                {props.groundInWorkspace ? (
                  <div className="composer-options__row">
                    <span>Folder</span>
                    {folderSelect}
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="composer-options__row">
              <span>Style</span>
              <select
                aria-label="Writing style"
                className="composer__style"
                title="Academic: cites only your own sources (a PDF you attach, or your folder with Use my folder) as numbered references [1], IEEE style, and checks every citation after the reply."
                value={props.writingMode}
                onChange={(e) => props.onWritingModeChange(e.target.value === "academic_ieee" ? "academic_ieee" : "normal")}
              >
                <option value="normal">Normal style</option>
                <option value="academic_ieee">Academic, numbered citations [1]</option>
              </select>
            </div>
            <div className="composer-options__row">
              <span>Skill</span>
              {props.skills.length > 0 ? (
                <select
                  aria-label="Skill"
                  className="composer__style"
                  title="Your own or imported instructions for how to do this kind of work. Stays on in this chat until you turn it off."
                  value={props.skill?.id ?? ""}
                  onChange={(e) => props.onSkillChange(e.target.value || null)}
                >
                  <option value="">None</option>
                  {props.skills.map((s) => (
                    <option key={s.id} value={s.id} title={s.description} disabled={sensitive && s.source === "imported"}>
                      {s.name}
                      {sensitive && s.source === "imported" ? " (off in sensitive folders)" : ""}
                    </option>
                  ))}
                </select>
              ) : null}
              <button type="button" className="btn btn--quiet" onClick={leave(props.onOpenSkills)}>
                {props.skills.length > 0 ? "Manage skills…" : "Add a skill…"}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}
