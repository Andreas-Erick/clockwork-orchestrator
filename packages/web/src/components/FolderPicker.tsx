import { useId } from "react";
import type { Workspace } from "@co/core";

/** What a sheet needs to let the user pick or add the project folder in place. */
export interface FolderControls {
  readonly workspaces: readonly Workspace[];
  readonly workspaceId: string | null;
  readonly onWorkspaceChange: (id: string) => void;
  readonly onUseNotesFolder: () => void;
  readonly onAddFolder: () => void;
}

/** The folder a task or report works in: a list when there are folders, two ways to get one when there are none. */
export function FolderPicker({ workspaces, workspaceId, onWorkspaceChange, onUseNotesFolder, onAddFolder }: FolderControls) {
  const id = useId();
  if (workspaces.length === 0) {
    return (
      <div className="notice" role="note">
        <p>No folder yet. Pick one with files you want help with, or start with an empty one.</p>
        <button type="button" className="btn" onClick={onAddFolder}>
          Add a folder…
        </button>
        <button type="button" className="btn" onClick={onUseNotesFolder}>
          Use a Clockwork notes folder
        </button>
      </div>
    );
  }
  return (
    <div className="field folder-picker">
      <label htmlFor={id}>Folder</label>
      <span className="folder-picker__row">
        <select id={id} value={workspaceId ?? ""} onChange={(e) => onWorkspaceChange(e.target.value)}>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
              {w.readOnly ? " (read-only)" : ""}
              {w.sensitive ? " (sensitive)" : ""}
            </option>
          ))}
        </select>
        <button type="button" className="btn btn--quiet" onClick={onAddFolder}>
          Add a folder…
        </button>
      </span>
    </div>
  );
}
