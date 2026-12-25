import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { ContainerStatus, McpServerConfig, Workspace, WorkspaceInstinct } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { desktop } from "../desktop-bridge.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { ContainerSetting } from "./ContainerSetting.tsx";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

/** What the add-server form will save, shown exactly (every argument) before the user confirms. */
type McpDraft =
  | { readonly name: string; readonly transport: "stdio"; readonly command: string; readonly args: string[] }
  | { readonly name: string; readonly transport: "http"; readonly url: string };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function McpMarkPill({ server }: { readonly server: McpServerConfig }) {
  if (!server.mark) return <span className="pill" title="Its tools are fingerprinted the first time Clockwork checks them.">Not yet checked</span>;
  if (server.mark.state === "pinned") {
    return (
      <span className="pill pill--ok" title={`Its launch command and tool list match what was recorded on ${new Date(server.mark.pinnedAt).toLocaleString()}.`}>
        Pinned
      </span>
    );
  }
  return <span className="pill pill--warn">Changed - review</span>;
}

interface Props {
  readonly open: boolean;
  readonly workspaces: readonly Workspace[];
  /** A folder being prepared from another screen; one at a time. */
  readonly preparingId: string | null;
  readonly onUseNotesFolder: () => void;
  readonly onClose: () => void;
  readonly onChanged: () => void;
  /** Models for delegated tasks (the Gear Train picker), shown under the folder form. */
  readonly taskModels?: ReactNode;
}

export function WorkspacesSheet({ open, workspaces, preparingId, onUseNotesFolder, onClose, onChanged, taskModels }: Props) {
  const ref = useModalDialog(open, onClose);
  const [path, setPath] = useState("");
  const [readOnly, setReadOnly] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Remove drops the folder and its RAG index with no undo: the first click arms it, the second (within 4 s) removes.
  const [removeArmedId, setRemoveArmedId] = useState<string | null>(null);
  // One shared error for every action in the sheet; scroll it into view so a failure low in the sheet isn't missed.
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const [ownIndexingId, setIndexingId] = useState<string | null>(null);
  const indexingId = ownIndexingId ?? preparingId;
  /** The folder just added, to offer the next step for it. */
  const [addedId, setAddedId] = useState<string | null>(null);
  const drop = useArmed();
  const [indexNotice, setIndexNotice] = useState<string | null>(null);

  const [selectedWsId, setSelectedWsId] = useState<string | null>(null);
  const [instincts, setInstincts] = useState<WorkspaceInstinct[]>([]);
  const [newRule, setNewRule] = useState("");

  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
  const [mcpTarget, setMcpTarget] = useState("");
  const [mcpDraft, setMcpDraft] = useState<McpDraft | null>(null);
  const [mcpChecking, setMcpChecking] = useState(false);
  const [mcpNotice, setMcpNotice] = useState<string | null>(null);

  const activeWsId = selectedWsId && workspaces.some((w) => w.id === selectedWsId) ? selectedWsId : (workspaces[0]?.id ?? null);

  useEffect(() => {
    if (!open) return;
    void api
      .mcpServers(false)
      .then((r) => setMcpServers(r.servers))
      .catch(() => undefined);
  }, [open]);

  useEffect(() => {
    if (!open || !activeWsId) {
      setInstincts([]);
      return;
    }
    void api
      .instincts(activeWsId)
      .then((r) => setInstincts(r.instincts))
      .catch(() => undefined);
  }, [open, activeWsId]);

  // Docker is asked only when a folder uses it, and followed only while an image downloads.
  const [containers, setContainers] = useState<ContainerStatus | null>(null);
  const usesContainers = workspaces.some((w) => w.container !== null);
  const downloading = containers !== null && Object.values(containers.images).includes("downloading");
  useEffect(() => {
    if (!open || !usesContainers) return;
    let current = true;
    const check = () =>
      void api
        .containers()
        .then((s) => current && setContainers(s))
        .catch(() => undefined);
    check();
    const timer = downloading ? window.setInterval(check, 2_000) : undefined;
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [open, usesContainers, downloading]);

  const add = async (e?: FormEvent, picked?: string) => {
    e?.preventDefault();
    const target = (picked ?? path).trim();
    if (!target || pending) return;
    setPending(true);
    setError(null);
    try {
      const { workspace } = await api.addWorkspace(target, readOnly, sensitive);
      setAddedId(workspace.sensitive ? null : workspace.id);
      setIndexNotice(null);
      setPath("");
      setSensitive(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't add that folder.");
    } finally {
      setPending(false);
    }
  };

  const remove = async (w: Workspace) => {
    if (removeArmedId !== w.id) {
      setRemoveArmedId(w.id);
      window.setTimeout(() => setRemoveArmedId((id) => (id === w.id ? null : id)), 4_000);
      return;
    }
    setRemoveArmedId(null);
    try {
      await api.removeWorkspace(w.id);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't remove that folder.");
    }
  };

  const indexWs = async (w: Workspace) => {
    if (indexingId) return;
    setIndexingId(w.id);
    setAddedId(null);
    setError(null);
    setIndexNotice(null);
    try {
      const res = await api.indexWorkspace(w.id);
      const scans =
        res.scannedPagesUnread > 0
          ? ` ${res.scannedPagesUnread} scanned PDF page${res.scannedPagesUnread === 1 ? " is" : "s are"} still unread: choose Update search again to continue reading them (a vision model, such as Qwen 3 VL 8B, is needed).`
          : "";
      setIndexNotice(
        `Ready to search: ${res.chunksIndexed} passages from ${res.filesIndexed} files${res.embedded ? " (word and meaning search)" : " (word search)"}.${res.moreFiles ? " The folder has more files than can be read. To search the rest, add a subfolder on its own." : ""}${scans}`,
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't prepare this folder for search.");
    } finally {
      setIndexingId(null);
    }
  };

  const addRule = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWsId || newRule.trim().length < 3) return;
    try {
      const res = await api.addInstinct(activeWsId, newRule.trim());
      setInstincts((prev) => [res.instinct, ...prev.filter((x) => x.id !== res.instinct.id)]);
      setNewRule("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save that rule.");
    }
  };

  const removeRule = async (id: string) => {
    if (!drop.confirmable(id)) return drop.arm(id);
    drop.disarm();
    setError(null);
    try {
      await api.deleteInstinct(id);
      setInstincts((prev) => prev.filter((x) => x.id !== id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't delete that rule. Try again.");
    }
  };

  // Step 1: show exactly what would run. Nothing is saved until the user confirms it (MCP security guidance).
  const previewMcp = (e: FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim() || !mcpTarget.trim()) return;
    setError(null);
    const parts = mcpTarget.trim().split(/\s+/);
    setMcpDraft(
      mcpTransport === "http"
        ? { name: mcpName.trim(), transport: "http", url: mcpTarget.trim() }
        : { name: mcpName.trim(), transport: "stdio", command: parts[0]!, args: parts.slice(1) },
    );
  };

  const saveMcp = async () => {
    if (!mcpDraft) return;
    setError(null);
    try {
      const res = await api.addMcpServer(mcpDraft);
      setMcpServers((prev) => [...prev, res.server]);
      setMcpDraft(null);
      setMcpName("");
      setMcpTarget("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't add that tool server.");
    }
  };

  const checkMcp = async () => {
    if (mcpChecking) return;
    setMcpChecking(true);
    setError(null);
    setMcpNotice(null);
    try {
      const res = await api.mcpServers(true);
      setMcpServers(res.servers);
      const held = res.servers.filter((s) => s.mark?.state === "changed").length;
      setMcpNotice(`${plural(res.tools.length, "tool")} ready.${held > 0 ? ` ${plural(held, "server")} paused until you review what changed.` : ""}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't check the tool servers.");
    } finally {
      setMcpChecking(false);
    }
  };

  const acceptMark = async (server: McpServerConfig) => {
    const pendingMark = server.mark?.pending;
    if (!pendingMark) return;
    setError(null);
    try {
      const res = await api.acceptMcpMark(server.id, { launchHash: pendingMark.launchHash, toolsHash: pendingMark.toolsHash });
      setMcpServers((prev) => prev.map((s) => (s.id === server.id ? res.server : s)));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't accept those changes.");
    }
  };

  const removeMcp = async (id: string) => {
    if (!drop.confirmable(id)) return drop.arm(id);
    drop.disarm();
    setError(null);
    try {
      await api.deleteMcpServer(id);
      setMcpServers((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't remove that tool. Try again.");
    }
  };
  const added = workspaces.find((w) => w.id === addedId && !w.indexedChunks) ?? null;

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="ws-title" style={{ inlineSize: "min(760px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="ws-title">Project folders</h2>
              <p style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-small)", color: "var(--ink-2)" }}>
                Folders the AI may read and (with your approval) change. Everything stays on this PC.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>
          <p
            style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" }}
          >
            Tasks you hand off only work inside these folders. Choose <strong>Prepare for search</strong> so chat can find and quote the right files.
          </p>

          {error ? (
            <div className="turn__error" role="alert" ref={errorRef}>
              <p>{error}</p>
              <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          ) : null}

          {indexNotice ? (
            <div className="notice notice--ok" role="status">
              <p>✓ {indexNotice}</p>
            </div>
          ) : null}

          {added ? (
            <div className="notice notice--ok" role="status">
              <p>Added {added.name}. Prepare it for search so chat and reports can use its files.</p>
              <button type="button" className="btn btn--primary" disabled={indexingId !== null} onClick={() => void indexWs(added)}>
                Prepare for search
              </button>
            </div>
          ) : null}

          {workspaces.length === 0 ? (
            <div className="notice" role="note">
              <p>No folders yet. Add one with files you want help with, or start with an empty one.</p>
              <button type="button" className="btn btn--primary" onClick={onUseNotesFolder}>
                Use a Clockwork notes folder
              </button>
            </div>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }}>
              {workspaces.map((w) => (
                <li key={w.id} className="engine__row">
                  <span className="engine__name">{w.name}</span>
                  <span className="engine__addr">{w.path}</span>
                  <span className="engine__state num">
                    {w.readOnly ? "read-only · " : ""}
                    {w.sensitive ? "sensitive · every read asks" : w.indexedChunks ? `Searchable: ${w.indexedChunks} passage${w.indexedChunks === 1 ? "" : "s"}` : "not searchable yet"}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    disabled={indexingId !== null || w.sensitive}
                    title={w.sensitive ? "Sensitive folders can't be searched from chat, so you approve each file read." : "Reads the files once so chat and reports can find passages in them. Stays on this PC."}
                    onClick={() => void indexWs(w)}
                  >
                    {indexingId === w.id ? "Preparing…" : w.indexedChunks ? "Update search" : "Prepare for search"}
                  </button>
                  <button
                    type="button"
                    className={removeArmedId === w.id ? "btn btn--danger" : "btn btn--quiet"}
                    style={{ marginInlineStart: "var(--s-2)" }}
                    onClick={() => void remove(w)}
                    aria-label={removeArmedId === w.id ? `Confirm removing ${w.name}` : `Remove ${w.name}. Your files stay where they are`}
                  >
                    {removeArmedId === w.id ? "Confirm remove" : "Remove"}
                  </button>
                  {w.readOnly ? null : <ContainerSetting workspace={w} status={containers} onStatus={setContainers} onChanged={onChanged} onError={setError} />}
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={(e) => void add(e)} style={{ display: "grid", gap: "var(--s-3)" }}>
            <div className="field">
              <label htmlFor="ws-path">Add folder path</label>
              <div style={{ display: "flex", gap: "var(--s-2)" }}>
                <input id="ws-path" style={{ flex: 1 }} placeholder="e.g. C:\Users\you\Documents\Thesis" value={path} onChange={(e) => (setPath(e.target.value), setError(null))} />
                {desktop ? (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void desktop?.pickFolder().then((p) => {
                        if (p) void add(undefined, p);
                      })
                    }
                  >
                    Browse…
                  </button>
                ) : null}
                <button type="submit" className="btn btn--primary" disabled={pending || !path.trim()}>
                  {pending ? "Adding…" : "Add folder"}
                </button>
              </div>

            </div>
            <label className="toggle" style={{ paddingInline: 0 }}>
              <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
              Read-only (the AI can look and answer questions, but can't change files, save Gmail drafts or add labels)
            </label>
            <label className="toggle" style={{ paddingInline: 0 }}>
              <input type="checkbox" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} />
              Sensitive (ask me before every file read too, and never make it searchable in chat)
            </label>
          </form>

          {taskModels}

          {workspaces.length > 0 ? (
            <details className="receipt">
              <summary>
                <span>Saved rules</span>
                <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>
                  Rules the AI follows on future tasks in this folder
                </span>
              </summary>
              <div className="receipt__body">
                {workspaces.length > 1 ? (
                  <select value={activeWsId ?? ""} onChange={(e) => setSelectedWsId(e.target.value)}>
                    {workspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <form onSubmit={(e) => void addRule(e)} style={{ display: "flex", gap: "var(--s-2)" }}>
                  <input
                    style={{ flex: 1, background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" }}
                    placeholder="e.g. Write dates as 24 December 2026" aria-label="New rule"
                    value={newRule}
                    onChange={(e) => setNewRule(e.target.value)}
                  />
                  <button type="submit" className="btn" disabled={newRule.trim().length < 3}>
                    Add rule
                  </button>
                </form>
                {instincts.length === 0 ? (
                  <p style={{ margin: 0, color: "var(--ink-2)" }}>
                    No saved rules yet. Rules you add here, or save when you edit or deny an approval, are applied automatically to future tasks.
                  </p>
                ) : (
                  <ul className="receipt__citations">
                    {instincts.map((inst) => (
                      <li key={inst.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--s-2)" }}>
                        <span style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
                          <span className="pill">{inst.source}</span> {inst.rule}
                        </span>
                        <button type="button" className={drop.armed === inst.id ? "btn btn--danger" : "btn btn--quiet"} style={{ flex: "none" }} onClick={() => void removeRule(inst.id)}>
                          <TwoStepLabel armed={drop.armed === inst.id} idle="Delete" confirm="Confirm delete" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          ) : null}

          <details className="receipt">
            <summary>
              <span>
                Extra tools (advanced) · {mcpServers.length} added
              </span>
              <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)", marginInlineStart: "var(--s-2)" }}>Connect other programs (MCP)</span>
            </summary>
            <div className="receipt__body">
              <p style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" }}>
                Connect other programs that give the AI new abilities (for example a database or a browser). Only add tools you trust.
              </p>
              <form onSubmit={previewMcp} style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                <input
                  placeholder="Tool name"
                  aria-label="Tool name"
                  value={mcpName}
                  onChange={(e) => (setMcpName(e.target.value), setMcpDraft(null))}
                  style={{ inlineSize: "140px", background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" }}
                />
                <select aria-label="How to connect" title="stdio starts a local program; Streamable HTTP connects to a URL." value={mcpTransport} onChange={(e) => (setMcpTransport(e.target.value as "stdio" | "http"), setMcpDraft(null))}>
                  <option value="stdio">Run a program (stdio)</option>
                  <option value="http">Connect to a URL (HTTP)</option>
                </select>
                <input
                  placeholder={mcpTransport === "http" ? "http://127.0.0.1:8900/mcp" : "node C:\\tools\\mcp-server.js"}
                  value={mcpTarget}
                  aria-label={mcpTransport === "http" ? "Server URL" : "Command to run"}
                  onChange={(e) => (setMcpTarget(e.target.value), setMcpDraft(null))}
                  style={{ flex: 1, minInlineSize: "200px", background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" }}
                />
                <button type="submit" className="btn" disabled={!mcpName.trim() || !mcpTarget.trim()}>
                  Add tool
                </button>
              </form>
              {mcpDraft ? (
                <div className="notice" role="group" aria-label="Confirm the tool server" style={{ flexDirection: "column", alignItems: "stretch" }}>
                  {mcpDraft.transport === "stdio" ? (
                    <>
                      <p>
                        Saving <strong>{mcpDraft.name}</strong> lets Clockwork start this program on your PC, exactly as written:
                      </p>
                      <p>
                        Program: <code>{mcpDraft.command}</code>
                      </p>
                      {mcpDraft.args.length > 0 ? (
                        <ol style={{ margin: 0, paddingInlineStart: "var(--s-5)" }} aria-label="Arguments">
                          {mcpDraft.args.map((a, i) => (
                            <li key={i} style={{ overflowWrap: "anywhere" }}>
                              <code>{a}</code>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p>No arguments.</p>
                      )}
                    </>
                  ) : (
                    <p>
                      Saving <strong>{mcpDraft.name}</strong> lets Clockwork connect to <code>{mcpDraft.url}</code>.
                    </p>
                  )}
                  <div style={{ display: "flex", gap: "var(--s-2)" }}>
                    <button type="button" className="btn" onClick={() => void saveMcp()}>
                      Save
                    </button>
                    <button type="button" className="btn btn--quiet" onClick={() => setMcpDraft(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
              {mcpServers.length > 0 ? (
                <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn--quiet"
                    disabled={mcpChecking}
                    title="Starts each server, lists its tools and compares them with what was recorded the first time."
                    onClick={() => void checkMcp()}
                  >
                    {mcpChecking ? "Checking…" : "Check tools now"}
                  </button>
                  {mcpNotice ? <span style={{ color: "var(--ink-2)", fontSize: "var(--fs-small)" }} role="status">{mcpNotice}</span> : null}
                </div>
              ) : null}
              {mcpServers.length > 0 ? (
                <ul className="receipt__citations">
                  {mcpServers.map((s) => (
                    <li key={s.id} style={{ display: "flex", flexDirection: "column", gap: "var(--s-1)" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--s-2)" }}>
                        <span style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
                          <strong>{s.name}</strong> ({s.transport}) <McpMarkPill server={s} /> · <code>{s.transport === "http" ? s.url : [s.command, ...s.args].join(" ")}</code>
                        </span>
                        <button type="button" className={drop.armed === s.id ? "btn btn--danger" : "btn btn--quiet"} style={{ flex: "none" }} onClick={() => void removeMcp(s.id)}>
                          <TwoStepLabel armed={drop.armed === s.id} idle="Remove" confirm="Confirm remove" />
                        </button>
                      </div>
                      {s.mark?.pending ? (
                        <div className="notice" role="group" aria-label={`What changed in ${s.name}`} style={{ flexDirection: "column", alignItems: "stretch" }}>
                          <p>Its tools are paused until you accept these changes:</p>
                          <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)", overflowWrap: "anywhere" }}>
                            {s.mark.pending.diff.launchChanged ? <li>How it starts changed, so it was not started.</li> : null}
                            {s.mark.pending.diff.added.length > 0 ? <li>New tools: {s.mark.pending.diff.added.join(", ")}</li> : null}
                            {s.mark.pending.diff.removed.length > 0 ? <li>Removed tools: {s.mark.pending.diff.removed.join(", ")}</li> : null}
                            {s.mark.pending.diff.changed.length > 0 ? <li>Changed description or inputs: {s.mark.pending.diff.changed.join(", ")}</li> : null}
                          </ul>
                          <div>
                            <button type="button" className="btn" onClick={() => void acceptMark(s)}>
                              Accept changes
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p style={{ margin: 0, color: "var(--ink-2)" }}>
                  Extra tools ask for your approval before they run, just like file changes do.
                </p>
              )}
            </div>
          </details>
        </div>
      ) : null}
    </dialog>
  );
}
