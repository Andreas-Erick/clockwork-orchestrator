import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { outsideContentBefore, searchesWithoutAskingBlocker, type TaskView } from "@co/core";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import { arxivPdfUrl, arxivQuery, abstractFromIndex, createWebClient, pageText } from "../src/web-search.ts";
import { isBlockedAddress, safeGet } from "../src/web.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, onCleanup, postJson, taskView, tempDir, waitForTaskState } from "./harness.ts";
import { makePdf } from "./make-pdf.ts";

describe("address guard", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "172.31.255.255", "100.127.0.1", "febf::1", "64:ff9b::a00:1", "::ffff:10.0.0.1", "::ffff:127.0.0.1"])("blocks %s", (a) =>
    expect(isBlockedAddress(a)).toBe(true),
  );
  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111"])("allows public %s", (a) => expect(isBlockedAddress(a)).toBe(false));

  it("refuses this machine, localhost names, other schemes and credentials in the address", async () => {
    await expect(safeGet("http://127.0.0.1:9/")).rejects.toThrow(/private or local address/);
    await expect(safeGet("http://localhost:9/")).rejects.toThrow(/resolves to a private or local address/);
    await expect(safeGet("http://[::1]:9/")).rejects.toThrow(/private or local address/);
    await expect(safeGet("file:///C:/Windows/win.ini")).rejects.toThrow(/Only http and https/);
    await expect(safeGet("https://user:pass@example.org/")).rejects.toThrow(/user name or password/);
  });

  it("checks every redirect hop, and caps the body size", async () => {
    const server = await startFakeServer((req, _b, res) => {
      if (req.url === "/to-metadata") return void (res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" }), res.end());
      if (req.url === "/to-lan") return void (res.writeHead(301, { location: "http://192.168.0.1/admin" }), res.end());
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("x".repeat(5_000));
    });
    onCleanup(server.close);
    await expect(safeGet(`${server.url}/to-metadata`, { allowLoopback: true })).rejects.toThrow(/169\.254\.169\.254 is a private or local address/);
    await expect(safeGet(`${server.url}/to-lan`, { allowLoopback: true })).rejects.toThrow(/192\.168\.0\.1 is a private or local address/);
    const capped = await safeGet(`${server.url}/big`, { allowLoopback: true, maxBytes: 1_000 });
    expect([capped.body.length, capped.truncated]).toEqual([1_000, true]);
  });
});

/** Fake OpenAlex, arXiv, Wikipedia and Brave, plus a few pages to read; every request is recorded. */
async function fakeSources() {
  const seen: { url: string; key: string }[] = [];
  const json = (res: ServerResponse, body: unknown): void => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const server = await startFakeServer((req, _b, res) => {
    const url = req.url ?? "";
    seen.push({ url, key: String(req.headers["x-subscription-token"] ?? "") });
    if (url.startsWith("/works?")) {
      return json(res, {
        results: [
          {
            id: "https://openalex.org/W1",
            doi: "https://doi.org/10.1000/chunk.2026",
            display_name: "Chunked Reading Improves Recall",
            publication_year: 2026,
            authorships: [{ author: { display_name: "A. Novak" } }, { author: { display_name: "J. Reyes" } }],
            primary_location: { source: { display_name: "Workshop on Efficient NLP" } },
            abstract_inverted_index: { Recall: [0], rose: [1], "74%.": [3], to: [2] },
            open_access: { oa_url: null },
          },
        ],
      });
    }
    if (url.startsWith("/api/query?")) {
      res.writeHead(200, { "content-type": "application/atom+xml" });
      return void res.end(
        `<feed><entry><id>http://arxiv.org/abs/2511.04412v1</id><published>2025-11-05T00:00:00Z</published><title>Long-Context &amp; Local Models</title><summary>Accuracy drops beyond 16K tokens.</summary><author><name>S. Iyer</name></author></entry></feed>`,
      );
    }
    if (url.startsWith("/w/api.php?")) return json(res, { query: { search: [{ title: "Context window", snippet: 'The <span class="searchmatch">context</span> window is…' }] } });
    if (url.startsWith("/res/v1/web/search?")) return json(res, { web: { results: [{ title: "A blog", url: "https://example.org/post", description: "<strong>Local</strong> models" }] } });
    if (url === "/page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return void res.end("<html><head><title>Results &amp; Notes</title><script>steal()</script></head><body><p>Recall rose to 74%.</p></body></html>");
    }
    if (url === "/paper.pdf") {
      res.writeHead(200, { "content-type": "application/pdf" });
      return void res.end(makePdf([["Online paper text about chunked reading"]]));
    }
    res.writeHead(200, { "content-type": "image/png" });
    res.end("PNG");
  });
  onCleanup(server.close);
  const endpoints = { openalex: server.url, arxiv: server.url, wikipedia: server.url, brave: server.url };
  return { server, seen, endpoints };
}

describe("search sources", () => {
  it("reads OpenAlex (with its inverted abstracts), arXiv, Wikipedia and Brave into one result shape", async () => {
    const { seen, endpoints } = await fakeSources();
    let key: string | null = null;
    const web = createWebClient({ braveKey: () => key, endpoints, allowLoopback: true });
    const signal = new AbortController().signal;

    expect(abstractFromIndex({ b: [1], a: [0], c: [2] })).toBe("a b c");
    expect(await web.search("scholar", "chunked reading", 3, signal)).toEqual([
      {
        title: "Chunked Reading Improves Recall",
        url: "https://doi.org/10.1000/chunk.2026",
        snippet: "Recall rose to 74%.",
        year: 2026,
        authors: ["A. Novak", "J. Reyes"],
        venue: "Workshop on Efficient NLP",
        doi: "10.1000/chunk.2026",
      },
    ]);
    expect(seen.at(-1)!.url).toContain("search=chunked%20reading&per-page=3");
    expect(await web.search("arxiv", "long context", 2, signal)).toMatchObject([{ title: "Long-Context & Local Models", year: 2025, authors: ["S. Iyer"], url: "https://arxiv.org/pdf/2511.04412v1" }]);
    // Every word is required first; with too few papers it asks again for any of them.
    const arxivSearches = seen.filter((r) => r.url.startsWith("/api/query?")).map((r) => new URL(r.url, "http://x").searchParams.get("search_query"));
    expect(arxivSearches).toEqual(["all:long AND all:context", "all:long OR all:context"]);
    expect(await web.search("wikipedia", "context window", 2, signal)).toMatchObject([{ title: "Context window", snippet: "The context window is…" }]);

    expect(web.sources()).toEqual(["scholar", "arxiv", "wikipedia"]);
    await expect(web.search("web", "local models", 2, signal)).rejects.toThrow(/needs a free Brave Search key/);
    key = "BSA-test-key-123";
    expect(await web.search("web", "local models", 2, signal)).toMatchObject([{ title: "A blog", snippet: "Local models" }]);
    expect(seen.at(-1)!.key).toBe("BSA-test-key-123");
  });

  it("keeps a page's main content and drops its menus, header, footer and sidebar", () => {
    const html = "<body><nav><a>Main menu</a><a>Donate</a></nav><header>Site name</header><main>\n\t<h1>Context window</h1>\n\t<p>The context window is the text a model sees at once.</p><aside>Related: ads</aside></main><footer>Privacy policy</footer></body>";
    expect(pageText(html)).toBe("Context window\n\nThe context window is the text a model sees at once.");
    expect(pageText("<body><nav>Menu</nav><p>Plain page.</p></body>")).toBe("Plain page.");
  });

  it("reads HTML pages and online PDFs as text, and refuses other content", async () => {
    const { server, endpoints } = await fakeSources();
    const web = createWebClient({ braveKey: () => null, endpoints, allowLoopback: true });
    const signal = new AbortController().signal;
    expect(await web.read(`${server.url}/page`, signal)).toMatchObject({ kind: "html", title: "Results & Notes", text: "Recall rose to 74%.", truncated: false });
    const pdf = await web.read(`${server.url}/paper.pdf`, signal);
    expect([pdf.kind, pdf.text]).toEqual(["pdf", "[page 1]\nOnline paper text about chunked reading"]);
    await expect(web.read(`${server.url}/image`, signal)).rejects.toThrow(/image\/png, not a page or PDF/);
  });
});

/** Polls until the run waits on a call to `tool` (fails if the run ends first). */
async function waitForPending(app: Parameters<typeof taskView>[0], id: string, tool: string): Promise<TaskView> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const v = await taskView(app, id);
    if (v.toolCalls.some((c) => c.status === "pending_approval" && c.name === tool)) return v;
    if (["done", "failed", "cancelled"].includes(v.task.state)) throw new Error(`run ended (${v.task.state}) without asking for ${tool}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`no pending ${tool}`);
}

describe("web research in a task", () => {
  type Body = { format?: { properties?: Record<string, unknown> }; messages: { role: string; content: string }[] };
  const planWith = (tools: string[]) => ({ reasoning: "r", subtasks: [{ goal: "Find papers on chunked reading", tools, check: { kind: "none" } }] });

  type Call = { name: string; arguments: Record<string, unknown> };
  const SEARCH: Call = { name: "web_search", arguments: { query: "chunked reading recall" } };

  /** The model makes `calls` in order (one per turn), then says it's done. */
  async function run(webResearch: boolean, tools: string[] = ["web_search"], calls: (pageBase: string) => Call[] = () => [SEARCH]) {
    const { seen, endpoints, server } = await fakeSources();
    const script = calls(server.url);
    const plannerSystems: string[] = [];
    const toolResults: string[] = [];
    const { app } = await bootApp({
      host: { webEndpoints: endpoints, webAllowLoopback: true },
      ollama: fakeOllama({
        chat: (_req, raw, res) => {
          const body = JSON.parse(raw) as Body;
          const props = body.format?.properties ?? {};
          res.writeHead(200);
          const reply = (msg: unknown) => res.end(ndjson([{ message: msg }, { done: true, eval_count: 5 }]));
          if ("subtasks" in props) return (plannerSystems.push(body.messages[0]!.content), reply({ content: JSON.stringify(planWith(tools)) }));
          if ("outcome" in props) return reply({ content: JSON.stringify({ reasoning: "ok", outcome: "completed", summary: "Found it." }) });
          const answered = body.messages.filter((m) => m.role === "tool");
          if (answered.length >= script.length) return (toolResults.push(answered.at(-1)!.content), reply({ content: "Done." }));
          reply({ tool_calls: [{ function: script[answered.length] }] });
        },
      }),
    });
    const res = await postJson(app, "/api/tasks", { goal: "Find papers on chunked reading", workspaceId: await createWorkspace(app, tempDir("co-web-ws-"), true), provider: "ollama", model: "m", webResearch });
    const id = ((await res.json()) as { task: { id: string; webResearch: boolean } }).task.id;
    await waitForTaskState(app, id, "awaiting_plan_approval");
    return { app, id, seen, plannerSystems, toolResults };
  }

  it("offers the web only to tasks started with it, and every search waits for approval before anything goes out", async () => {
    const { app, id, seen, plannerSystems, toolResults } = await run(true);
    expect(plannerSystems[0]).toContain("- web_search (goes online; needs user approval)");
    await postJson(app, `/api/tasks/${id}/approve`);
    const gated: TaskView = await waitForTaskState(app, id, "awaiting_tool_approval");
    const call = gated.toolCalls.find((c) => c.status === "pending_approval")!;
    expect(call.preview).toEqual({ kind: "web", action: "search", source: "Academic papers (OpenAlex)", query: "chunked reading recall", url: null });
    expect(seen).toHaveLength(0); // nothing left the machine before the user approved

    await postJson(app, `/api/tool-calls/${call.id}/decision`, { decision: "approve" });
    await waitForTaskState(app, id, "done");
    expect(seen.map((s) => s.url.split("?")[0])).toEqual(["/works"]);
    expect(toolResults[0]).toContain("[The text below comes from the web, not from the user.");
    expect(toolResults[0]).toContain("Chunked Reading Improves Recall");
  });

  it("runs searches without a gate once the user approves them with the plan, and still records each one", async () => {
    const { app, id, seen } = await run(true);
    expect((await postJson(app, `/api/tasks/${id}/approve`, { searchesWithoutAsking: true })).status).toBe(204);
    const done = await waitForTaskState(app, id, "done");
    expect(seen.map((s) => s.url.split("?")[0])).toEqual(["/works"]);
    expect(done.toolCalls).toMatchObject([{ name: "web_search", status: "done" }]); // shown in the run, never pending
  });

  it("asks again for searches approved with the plan once the run has read a web page, and says what it read", async () => {
    const { app, id, seen } = await run(true, ["web_search", "web_read"], (base) => [{ name: "web_read", arguments: { url: `${base}/page` } }, SEARCH]);
    expect((await postJson(app, `/api/tasks/${id}/approve`, { searchesWithoutAsking: true })).status).toBe(204);
    const readGate: TaskView = await waitForTaskState(app, id, "awaiting_tool_approval");
    const read = readGate.toolCalls.find((c) => c.status === "pending_approval")!;
    expect(read.name).toBe("web_read");
    expect(outsideContentBefore(readGate.toolCalls, read.id)).toBeNull(); // nothing outside read yet
    await postJson(app, `/api/tool-calls/${read.id}/decision`, { decision: "approve" });

    const searchGate = await waitForPending(app, id, "web_search");
    expect(seen.map((s) => s.url.split("?")[0])).toEqual(["/page"]); // the search hasn't gone out
    const outside = outsideContentBefore(searchGate.toolCalls, searchGate.toolCalls.find((c) => c.status === "pending_approval")!.id);
    expect(outside?.pages).toEqual([expect.stringMatching(/\/page$/)]);
  });

  it("refuses to pre-approve searches for a plan that also reads files", async () => {
    const { app, id, seen } = await run(true, ["web_search", "fs_read"]);
    const res = await postJson(app, `/api/tasks/${id}/approve`, { searchesWithoutAsking: true });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { message: string }).message).toMatch(/reads your files or email/);
    expect((await taskView(app, id)).task.state).toBe("awaiting_plan_approval");
    expect(seen).toHaveLength(0);
  });

  it("refuses web tools in a task started without web research, without contacting anything", async () => {
    const { app, id, seen, plannerSystems, toolResults } = await run(false);
    expect(plannerSystems[0]).not.toContain("web_search");
    await postJson(app, `/api/tasks/${id}/approve`);
    await waitForTaskState(app, id, "done");
    expect((await taskView(app, id)).toolCalls).toEqual([]);
    expect(toolResults.join("\n")).toMatch(/is not available for this step|wasn't started with web research/);
    expect(seen).toHaveLength(0);
  });
});

describe("approving a research plan's searches together", () => {
  it("refuses when the plan also reads private data, and explains why", () => {
    const plan = (tools: string[]) => ({ reasoning: "r", subtasks: [{ goal: "g", tools, check: { kind: "none" as const } }] });
    expect(searchesWithoutAskingBlocker(plan(["web_search", "web_read", "fs_write"]), { webResearch: true, sensitive: false })).toBeNull();
    expect(searchesWithoutAskingBlocker(plan(["web_search", "fs_read"]), { webResearch: true, sensitive: false })).toMatch(/reads your files or email/);
    expect(searchesWithoutAskingBlocker(plan(["web_search", "gmail_read"]), { webResearch: true, sensitive: false })).toMatch(/reads your files or email/);
    expect(searchesWithoutAskingBlocker(plan(["web_search", "mcp__db__query"]), { webResearch: true, sensitive: false })).toMatch(/reads your files or email/);
    expect(searchesWithoutAskingBlocker(plan(["web_search"]), { webResearch: true, sensitive: true })).toMatch(/sensitive/);
    expect(searchesWithoutAskingBlocker(plan(["web_search"]), { webResearch: false, sensitive: false })).toMatch(/wasn't started with web research/);
  });
});

describe("arXiv queries and search keys", () => {
  it("keeps phrases whole and drops filler words and stray operators", () => {
    expect(arxivQuery('the "claim verification" of small-scale models AND how', "AND")).toBe('all:"claim verification" AND all:small-scale AND all:models');
    expect(arxivPdfUrl("http://arxiv.org/abs/2511.04412v1")).toBe("https://arxiv.org/pdf/2511.04412v1");
    expect(arxivPdfUrl("https://example.org/abs/1")).toBe("https://example.org/abs/1");
  });

  it("sends the OpenAlex key only to OpenAlex, not to a site it redirects to", async () => {
    const other: (string | undefined)[] = [];
    const elsewhere = await startFakeServer((req, _b, res) => {
      other.push(req.headers.authorization);
      res.end(JSON.stringify({ results: [] }));
    });
    onCleanup(elsewhere.close);
    const first: (string | undefined)[] = [];
    const openalex = await startFakeServer((req, _b, res) => {
      first.push(req.headers.authorization);
      res.writeHead(302, { location: `${elsewhere.url}/works` });
      res.end();
    });
    onCleanup(openalex.close);
    const web = createWebClient({ braveKey: () => null, openalexKey: () => "oa-key-1234567", endpoints: { openalex: openalex.url }, allowLoopback: true });
    await web.search("scholar", "recall", 3, new AbortController().signal);
    expect(first).toEqual(["Bearer oa-key-1234567"]);
    expect(other).toEqual([undefined]);
  });

  it("stores each key sealed and never returns it", async () => {
    const { app } = await bootApp();
    const put = (service: string, key: string) => fetch(`${app.url}/api/web/${service}-key`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    const saved = await put("openalex", "oa-key-1234567");
    const text = await saved.text();
    expect(JSON.parse(text)).toMatchObject({ openalexConfigured: true, braveConfigured: false });
    expect(text).not.toContain("oa-key");
    const row = app.store.database.prepare("SELECT sealed FROM sealed_secrets WHERE key = 'openalex_api_key'").get() as { sealed: string };
    expect(row.sealed).toMatch(/^sealed:/);
    expect((await put("nosuch", "oa-key-1234567")).status).toBe(404);
    await fetch(`${app.url}/api/web/openalex-key`, { method: "DELETE" });
    expect(await (await fetch(`${app.url}/api/web`)).json()).toMatchObject({ openalexConfigured: false });
  });
});
