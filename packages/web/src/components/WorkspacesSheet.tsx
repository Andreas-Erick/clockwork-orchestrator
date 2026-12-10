import { useEffect, useRef, useState, type FormEvent } from "react";
import type { McpServerConfig, Workspace, WorkspaceInstinct } from "@co/core";
import { ApiError, api } from "../api/client.ts";
import { desktop } from "../desktop-bridge.ts";
import { useModalDialog } from "../lib/hooks.ts";

interface Props {
  readonly open: boolean;
  readonly workspaces: readonly Workspace[];
  readonly onClose: () => void;
  readonly onChanged: () => void;
}

export function WorkspacesSheet({ open, workspaces, onClose, onChanged }: Props) {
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
  const [indexingId, setIndexingId] = useState<string | null>(null);
  const [indexNotice, setIndexNotice] = useState<string | null>(null);

  const [selectedWsId, setSelectedWsId] = useState<string | null>(null);
  const [instincts, setInstincts] = useState<WorkspaceInstinct[]>([]);
  const [newRule, setNewRule] = useState("");

  const [mcpServers, setMcpServers] = useState<McpServerConfig[]>([]);
  const [mcpName, setMcpName] = useState("");
  const [mcpTransport, setMcpTransport] = useState<"stdio" | "http">("stdio");
  const [mcpTarget, setMcpTarget] = useState("");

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

  const add = async (e?: FormEvent, picked?: string) => {
    e?.preventDefault();
    const target = (picked ?? path).trim();
    if (!target || pending) return;
    setPending(true);
    setError(null);
    try {
      await api.addWorkspace(target, readOnly, sensitive);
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
    setError(null);
    setIndexNotice(null);
    try {
      const res = await api.indexWorkspace(w.id);
      setIndexNotice(
        `Indexed ${res.chunksIndexed} contextual chunks across ${res.filesIndexed} files (${res.embedded ? "Hybrid FTS5 BM25 + Dense Vector RRF" : "Zero-VRAM SQLite FTS5 BM25"}).`,
      );
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't index workspace.");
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
      setError(err instanceof ApiError ? err.message : "Couldn't save workspace instinct.");
    }
  };

  const removeRule = async (id: string) => {
    try {
      await api.deleteInstinct(id);
      setInstincts((prev) => prev.filter((x) => x.id !== id));
    } catch {
      // ignore
    }
  };

  const addMcp = async (e: FormEvent) => {
    e.preventDefault();
    if (!mcpName.trim() || !mcpTarget.trim()) return;
    setError(null);
    try {
      const parts = mcpTarget.trim().split(/\s+/);
      const body =
        mcpTransport === "http"
          ? { name: mcpName.trim(), transport: "http" as const, url: mcpTarget.trim() }
          : { name: mcpName.trim(), transport: "stdio" as const, command: parts[0]!, args: parts.slice(1) };
      const res = await api.addMcpServer(body);
      setMcpServers((prev) => [...prev, res.server]);
      setMcpName("");
      setMcpTarget("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't add MCP server.");
    }
  };

  const removeMcp = async (id: string) => {
    try {
      await api.deleteMcpServer(id);
      setMcpServers((prev) => prev.filter((s) => s.id !== id));
    } catch {
      // ignore
    }
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="ws-title" style={{ inlineSize: "min(760px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <h2 id="ws-title">Workspaces, Hybrid RAG &amp; MCP Tools</h2>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>
          <p style={{ margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" }}>
            Delegated runs and RAG chat operate strictly inside these folders. Index a folder to enable 5-stage SQLite Hybrid RAG in Chat.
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

          {workspaces.length === 0 ? (
            <p style={{ margin: 0 }}>No folders yet. Add the project folder you want the model to work in.</p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-2)" }}>
              {workspaces.map((w) => (
                <li key={w.id} className="engine__row">
                  <span className="engine__name">{w.name}</span>
                  <span className="engine__addr">{w.path}</span>
                  <span className="engine__state num">
                    {w.readOnly ? "read-only · " : ""}
                    {w.sensitive ? "sensitive · every read asks" : w.indexedChunks ? `${w.indexedChunks} RAG chunks` : "not indexed"}
                  </span>
                  <button
                    type="button"
                    className="btn"
                    disabled={indexingId !== null || w.sensitive}
                    title={w.sensitive ? "Sensitive folders are never indexed, so each file read stays behind your approval." : undefined}
                    onClick={() => void indexWs(w)}
                  >
                    {indexingId === w.id ? "Indexing…" : w.indexedChunks ? "Re-index RAG" : "Index RAG"}
                  </button>
                  <button
                    type="button"
                    className={removeArmedId === w.id ? "btn btn--danger" : "btn btn--quiet"}
                    style={{ marginInlineStart: "var(--s-2)" }}
                    onClick={() => void remove(w)}
                    aria-label={removeArmedId === w.id ? `Confirm removing workspace ${w.name}` : `Remove workspace ${w.name}`}
                  >
                    {removeArmedId === w.id ? "Confirm remove" : "Remove"}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <form onSubmit={(e) => void add(e)} style={{ display: "grid", gap: "var(--s-3)" }}>
            <div className="field">
              <label htmlFor="ws-path">Add folder path</label>
              <div style={{ display: "flex", gap: "var(--s-2)" }}>
                <input id="ws-path" style={{ flex: 1 }} placeholder="C:\dev\my-project" value={path} onChange={(e) => (setPath(e.target.value), setError(null))} />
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
              Read-only (the model can look and answer via RAG, but never change anything)
            </label>
            <label className="toggle" style={{ paddingInline: 0 }}>
              <input type="checkbox" checked={sensitive} onChange={(e) => setSensitive(e.target.checked)} />
              Sensitive (ask me before every file read too, and never index it for chat)
            </label>
          </form>

          {workspaces.length > 0 ? (
            <details className="receipt">
              <summary>
                <span>Workspace Instincts (PCO dynamically routes top 4 rules per run)</span>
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
                    placeholder="e.g. Always use .ts import extensions and avoid TypeScript enums"
                    value={newRule}
                    onChange={(e) => setNewRule(e.target.value)}
                  />
                  <button type="submit" className="btn" disabled={newRule.trim().length < 3}>
                    Add rule
                  </button>
                </form>
                {instincts.length === 0 ? (
                  <p style={{ margin: 0, color: "var(--ink-2)" }}>
                    No instincts stored yet. Rules added here—or saved when you edit or deny an approval gate—are routed automatically into future tasks.
                  </p>
                ) : (
                  <ul className="receipt__citations">
                    {instincts.map((inst) => (
                      <li key={inst.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--s-2)" }}>
                        <span style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
                          <span className="pill">{inst.source}</span> {inst.rule}
                        </span>
                        <button type="button" className="btn btn--quiet icon-btn" style={{ flex: "none" }} aria-label="Delete rule" onClick={() => void removeRule(inst.id)}>
                          ✕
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
              <span>MCP Tool Servers ({mcpServers.length} configured · automatic &gt;12-tool router active)</span>
            </summary>
            <div className="receipt__body">
              <form onSubmit={(e) => void addMcp(e)} style={{ display: "flex", gap: "var(--s-2)", flexWrap: "wrap" }}>
                <input
                  placeholder="Server name"
                  value={mcpName}
                  onChange={(e) => setMcpName(e.target.value)}
                  style={{ inlineSize: "140px", background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" }}
                />
                <select value={mcpTransport} onChange={(e) => setMcpTransport(e.target.value as "stdio" | "http")}>
                  <option value="stdio">stdio</option>
                  <option value="http">Streamable HTTP</option>
                </select>
                <input
                  placeholder={mcpTransport === "http" ? "http://127.0.0.1:8900/mcp" : "node C:\\tools\\mcp-server.js"}
                  value={mcpTarget}
                  onChange={(e) => setMcpTarget(e.target.value)}
                  style={{ flex: 1, minInlineSize: "200px", background: "var(--bg-well)", border: "1px solid var(--hairline-strong)", borderRadius: "var(--r-sm)", padding: "6px 10px" }}
                />
                <button type="submit" className="btn" disabled={!mcpName.trim() || !mcpTarget.trim()}>
                  Add MCP
                </button>
              </form>
              {mcpServers.length > 0 ? (
                <ul className="receipt__citations">
                  {mcpServers.map((s) => (
                    <li key={s.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "var(--s-2)" }}>
                      <span style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
                        <strong>{s.name}</strong> ({s.transport}) · <code>{s.transport === "http" ? s.url : `${s.command} ${s.args.join(" ")}`}</code>
                      </span>
                      <button type="button" className="btn btn--quiet" style={{ flex: "none" }} onClick={() => void removeMcp(s.id)}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p style={{ margin: 0, color: "var(--ink-2)" }}>
                  External MCP tool calls pass through the exact same human approval gate as local mutating tools.
                </p>
              )}
            </div>
          </details>
        </div>
      ) : null}
    </dialog>
  );
}
