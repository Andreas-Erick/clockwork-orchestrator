import { mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  AcceptMcpMarkBody,
  ApprovePlanBody,
  AppError,
  CreateInstinctBody,
  CreateMcpServerBody,
  CreateTaskBody,
  CreateWorkspaceBody,
  UpdateWorkspaceBody,
  DecideToolCallBody,
  EditPlanBody,
  ListQuery,
  TaskId,
  ToolCallId,
  WorkspaceId,
  type TaskView,
} from "@co/core";
import type { DelegationService } from "./delegation.ts";
import type { EnginesService } from "./engines.ts";
import { SECURITY_HEADERS, openSse, parseOrThrow, readJsonBody, sendJson, type Route } from "./http.ts";
import { assertSafeMcpUrl, discoverMcpTools } from "./mcp.ts";
import { assertWorkspaceRootAllowed } from "./path-guard.ts";
import type { RagService } from "./rag.ts";
import type { TaskStore } from "./task-store.ts";

const ID = "([0-9a-fA-F-]{36})";
const UuidParam = z.string().uuid();

export function buildDelegationRoutes(deps: {
  tasks: TaskStore;
  delegation: DelegationService;
  engines: EnginesService;
  rag: RagService;
  /** Where the one-click "Clockwork notes" folder lives (Documents by default; tests use a temp folder). */
  notesDir: string;
}): Route[] {
  const { tasks, delegation, engines, rag } = deps;
  const requireTask = (raw: string | undefined) => {
    const id = parseOrThrow(TaskId, raw);
    if (!tasks.getTask(id)) throw new AppError("not_found", "That run doesn't exist.");
    return id;
  };
  const requireWorkspace = (raw: string | undefined) => {
    const id = parseOrThrow(WorkspaceId, raw);
    const ws = tasks.getWorkspace(id);
    if (!ws) throw new AppError("not_found", "That folder isn't in Clockwork any more.");
    return ws;
  };
  const noContent = (res: Parameters<Route["handler"]>[0]["res"]) => {
    res.writeHead(204, SECURITY_HEADERS);
    res.end();
  };

  return [
    { method: "GET", pattern: /^\/api\/workspaces$/, handler: async ({ res }) => sendJson(res, 200, { workspaces: tasks.listWorkspaces() }) },
    {
      method: "POST",
      pattern: /^\/api\/workspaces$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, CreateWorkspaceBody);
        if (!path.isAbsolute(body.path) || body.path.startsWith("\\\\") || body.path.startsWith("//")) {
          throw new AppError("validation_failed", "Give the full path of a folder on this computer, like C:\\Users\\you\\Documents\\Thesis.");
        }
        const info = await stat(body.path).catch(() => null);
        if (!info?.isDirectory()) throw new AppError("validation_failed", "That folder doesn't exist.");
        const real = await realpath(body.path);
        assertWorkspaceRootAllowed(real);
        if (tasks.listWorkspaces().some((w) => w.path.toLowerCase() === real.toLowerCase())) throw new AppError("conflict", "That folder is already added.");
        sendJson(res, 201, { workspace: tasks.createWorkspace({ name: body.name || path.basename(real) || real, path: real, readOnly: body.readOnly ?? false, sensitive: body.sensitive ?? false }) });
      },
    },
    {
      // Email and research tasks need somewhere to keep notes; this makes (or reuses) one folder in one click.
      method: "POST",
      pattern: /^\/api\/workspaces\/notes-folder$/,
      handler: async ({ res }) => {
        await mkdir(deps.notesDir, { recursive: true });
        const real = await realpath(deps.notesDir);
        assertWorkspaceRootAllowed(real);
        const existing = tasks.listWorkspaces().find((w) => w.path.toLowerCase() === real.toLowerCase());
        if (existing) return sendJson(res, 200, { workspace: existing });
        sendJson(res, 201, { workspace: tasks.createWorkspace({ name: "Clockwork notes", path: real, readOnly: false, sensitive: false }) });
      },
    },
    {
      method: "PATCH",
      pattern: new RegExp(`^/api/workspaces/${ID}$`),
      handler: async ({ req, res, params }) => {
        const ws = requireWorkspace(params[0]);
        const body = await readJsonBody(req, UpdateWorkspaceBody);
        if (delegation.isActive(ws.id)) throw new AppError("conflict", "A task is still working in this folder. Change this when it has finished, or cancel it first.");
        // Its commands were written for the old place, and its review says they run there.
        if (tasks.hasWaitingPlan(ws.id)) throw new AppError("conflict", "A plan for this folder is waiting for your approval, and its commands were written for where they run now. Run or cancel it first.");
        sendJson(res, 200, { workspace: tasks.setWorkspaceContainer(ws.id, body.container) });
      },
    },
    {
      method: "DELETE",
      pattern: new RegExp(`^/api/workspaces/${ID}$`),
      handler: async ({ res, params }) => {
        const id = parseOrThrow(WorkspaceId, params[0]);
        if (delegation.isActive(id)) throw new AppError("conflict", "A run is still working in this folder. Cancel it first.");
        const waiting = tasks.listSetAside().filter((c) => tasks.getTask(c.taskId)?.workspaceId === id).length;
        if (waiting > 0) throw new AppError("conflict", `${waiting} proposed email change${waiting === 1 ? "" : "s"} from this folder's tasks still wait${waiting === 1 ? "s" : ""} for your review. Approve or dismiss ${waiting === 1 ? "it" : "them"} first.`);
        if (!tasks.deleteWorkspace(id)) throw new AppError("not_found", "That folder isn't in Clockwork any more.");
        noContent(res);
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/workspaces/${ID}/index$`),
      handler: async ({ res, params, signal }) => {
        const ws = requireWorkspace(params[0]);
        // Indexing reads every file with no gate, which would bypass a sensitive workspace's per-read approval.
        if (ws.sensitive) throw new AppError("forbidden", "This folder is marked sensitive, so chat can't search it. Each file read is approved one by one.");
        const stats = await rag.indexWorkspace(ws, signal);
        sendJson(res, 200, { workspace: tasks.getWorkspace(ws.id)!, ...stats });
      },
    },
    {
      method: "GET",
      pattern: new RegExp(`^/api/workspaces/${ID}/instincts$`),
      handler: async ({ res, params }) => {
        const ws = requireWorkspace(params[0]);
        sendJson(res, 200, { instincts: tasks.listInstincts(ws.id) });
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/workspaces/${ID}/instincts$`),
      handler: async ({ req, res, params }) => {
        const ws = requireWorkspace(params[0]);
        const body = await readJsonBody(req, CreateInstinctBody);
        sendJson(res, 201, { instinct: tasks.addInstinct({ workspaceId: ws.id, rule: body.rule, source: "user" }) });
      },
    },
    {
      method: "DELETE",
      pattern: new RegExp(`^/api/instincts/${ID}$`),
      handler: async ({ res, params }) => {
        const id = parseOrThrow(UuidParam, params[0]);
        if (!tasks.deleteInstinct(id)) throw new AppError("not_found", "That saved rule doesn't exist any more.");
        noContent(res);
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/mcp\/servers$/,
      handler: async ({ res }) => sendJson(res, 200, { servers: tasks.listMcpServers(), tools: [] }),
    },
    {
      // Discovery starts every registered stdio server, so it is a POST, never a GET with side effects ([SEC-04]).
      method: "POST",
      pattern: /^\/api\/mcp\/servers\/discover$/,
      handler: async ({ res, signal, log }) => {
        // Each check is compared with the server's Assay Mark; a changed server's tools are withheld (quarantined).
        const tools = await discoverMcpTools(tasks.listMcpServers(), signal, log, tasks);
        sendJson(res, 200, { servers: tasks.listMcpServers(), tools });
      },
    },
    {
      // The user reviewed a changed mark's diff and accepts it: the server's tools are offered again.
      method: "POST",
      pattern: new RegExp(`^/api/mcp/servers/${ID}/mark/accept$`),
      handler: async ({ req, res, params, log }) => {
        const id = parseOrThrow(UuidParam, params[0]);
        const body = await readJsonBody(req, AcceptMcpMarkBody);
        const accepted = tasks.acceptMcpMark(id, body);
        if (accepted === undefined) throw new AppError("not_found", "That MCP server doesn't exist.");
        if (accepted === "stale") throw new AppError("conflict", "This server changed again since you looked. Check it again and review the new changes.");
        log.info("mcp_mark_accepted", { server: accepted.name });
        sendJson(res, 200, { server: accepted });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/mcp\/servers$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, CreateMcpServerBody);
        if (body.transport === "stdio" && !body.command) {
          throw new AppError("validation_failed", "Give the executable command for a stdio MCP server.");
        }
        if (body.transport === "http") {
          if (!body.url) throw new AppError("validation_failed", "Give the HTTP URL for a Streamable HTTP MCP server.");
          assertSafeMcpUrl(body.url);
        }
        if (tasks.listMcpServers().some((s) => s.name.toLowerCase() === body.name.toLowerCase())) {
          throw new AppError("conflict", `An MCP server named "${body.name}" already exists.`);
        }
        sendJson(res, 201, {
          server: tasks.addMcpServer({
            name: body.name,
            transport: body.transport,
            command: body.command,
            args: body.args,
            url: body.url,
          }),
        });
      },
    },
    {
      method: "DELETE",
      pattern: new RegExp(`^/api/mcp/servers/${ID}$`),
      handler: async ({ res, params }) => {
        const id = parseOrThrow(UuidParam, params[0]);
        if (!tasks.deleteMcpServer(id)) throw new AppError("not_found", "That MCP server doesn't exist.");
        noContent(res);
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/tasks$/,
      handler: async ({ res, url }) => {
        const q = parseOrThrow(ListQuery, Object.fromEntries(url.searchParams));
        const page = tasks.listTasks(q.limit, q.before);
        const shown = new Set(page.map((t) => t.id));
        const open = q.before === undefined ? tasks.listOpenTasks().filter((t) => !shown.has(t.id)) : [];
        sendJson(res, 200, { tasks: [...page, ...open], nextBefore: page.length === q.limit ? page.at(-1)!.updatedAt : null });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/tasks$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, CreateTaskBody);
        const workspace = tasks.getWorkspace(body.workspaceId);
        if (!workspace) throw new AppError("not_found", "That folder isn't in Clockwork any more.");
        if (!engines.provider(body.provider)) throw new AppError("validation_failed", `Unknown engine "${body.provider}".`);
        sendJson(res, 201, { task: delegation.createTask({ goal: body.goal, workspace, provider: body.provider, model: body.model, roles: body.roles, webResearch: body.webResearch }) });
      },
    },
    { method: "GET", pattern: new RegExp(`^/api/tasks/${ID}$`), handler: async ({ res, params }) => sendJson(res, 200, tasks.view(requireTask(params[0]))) },
    {
      method: "GET",
      pattern: new RegExp(`^/api/tasks/${ID}/stream$`),
      handler: async ({ res, params, signal }) => {
        const id = requireTask(params[0]);
        const sse = openSse<TaskView>(res);
        const unsubscribe = delegation.subscribe(id, (view) => sse.send(view));
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        unsubscribe();
        sse.end();
      },
    },
    {
      method: "PUT",
      pattern: new RegExp(`^/api/tasks/${ID}/plan$`),
      handler: async ({ req, res, params }) => {
        const id = requireTask(params[0]);
        const { plan } = await readJsonBody(req, EditPlanBody);
        sendJson(res, 200, delegation.editPlan(id, plan));
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/tasks/${ID}/approve$`),
      handler: async ({ req, res, params }) => {
        const id = requireTask(params[0]);
        const hasBody = Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
        const body = hasBody ? await readJsonBody(req, ApprovePlanBody) : {};
        delegation.approvePlan(id, body);
        noContent(res);
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/tasks/${ID}/cancel$`),
      handler: async ({ res, params }) => {
        delegation.cancel(requireTask(params[0]));
        noContent(res);
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/tasks/${ID}/replan$`),
      handler: async ({ res, params }) => {
        const task = delegation.replanFromTask(requireTask(params[0]));
        sendJson(res, 201, { task });
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/tasks/${ID}/revert$`),
      handler: async ({ res, params }) => {
        const out = await delegation.revertTask(requireTask(params[0]));
        sendJson(res, 200, out);
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/tool-calls/${ID}/decision$`),
      handler: async ({ req, res, params }) => {
        const id = parseOrThrow(ToolCallId, params[0]);
        await delegation.decide(id, await readJsonBody(req, DecideToolCallBody));
        noContent(res);
      },
    },
  ];
}
