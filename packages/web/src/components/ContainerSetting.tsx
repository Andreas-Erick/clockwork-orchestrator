import { useState } from "react";
import type { ContainerEnvironment, ContainerStatus, Workspace } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { ENVIRONMENT_NAME, containerStateText } from "../lib/container-view.ts";

const ENVIRONMENTS = Object.keys(ENVIRONMENT_NAME) as ContainerEnvironment[];

/** Whether a folder's commands run in a container, and what is still needed for that (ADR-0034). */
export function ContainerSetting({
  workspace,
  status,
  onStatus,
  onChanged,
  onError,
}: {
  readonly workspace: Workspace;
  readonly status: ContainerStatus | null;
  readonly onStatus: (status: ContainerStatus) => void;
  readonly onChanged: () => void;
  readonly onError: (message: string) => void;
}) {
  const [saving, setSaving] = useState(false);
  const env = workspace.container;

  const choose = async (container: ContainerEnvironment | null) => {
    if (saving) return;
    setSaving(true);
    try {
      await api.setWorkspaceContainer(workspace.id, container);
      onChanged();
      if (container) onStatus(await api.containers());
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't change where commands run.");
    } finally {
      setSaving(false);
    }
  };

  const download = async (container: ContainerEnvironment) => {
    try {
      onStatus(await api.downloadContainerImage(container));
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't start the download.");
    }
  };

  return (
    <div className="container-setting">
      <label className="toggle toggle--block">
        <input type="checkbox" checked={env !== null} disabled={saving} onChange={(e) => void choose(e.target.checked ? "node" : null)} />
        Run commands in a container (they see only this folder, and need Docker)
      </label>
      {env ? (
        <div className="inline-form">
          <select aria-label={`Container for ${workspace.name}`} value={env} disabled={saving} onChange={(e) => void choose(ENVIRONMENTS.find((x) => x === e.target.value) ?? null)}>
            {ENVIRONMENTS.map((x) => (
              <option key={x} value={x}>
                {ENVIRONMENT_NAME[x]}
              </option>
            ))}
          </select>
          <span className="engine__state container-setting__state" role="status">
            {containerStateText(status, env)}
          </span>
          {status && status.problem === null && status.images[env] === "missing" ? (
            <button type="button" className="btn" onClick={() => void download(env)}>
              Download {ENVIRONMENT_NAME[env]}
            </button>
          ) : null}
          {status?.problem ? (
            <button type="button" className="btn btn--quiet" onClick={() => void api.containers().then(onStatus).catch(() => onError("Couldn't check Docker."))}>
              Check again
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
