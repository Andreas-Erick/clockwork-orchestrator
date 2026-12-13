import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { reportFileName, type ResearchGathered, type ResearchPlan, type ResearchReportEvent } from "@co/core";
import { startFakeServer } from "../../providers/test/fake-server.ts";
import { withinBudget } from "../src/research.ts";
import { bootApp, createWorkspace, fakeOllama, ndjson, onCleanup, postJson, readSse, tempDir } from "./harness.ts";

type Body = { format?: unknown; messages: { role: string; content: string }[] };

/** OpenAlex and a web page, recording every request that reaches "the internet". */
async function fakeWeb() {
  const seen: string[] = [];
  const server = await startFakeServer((req, _b, res) => {
    const url = req.url ?? "";
    seen.push(url);
    if (url.startsWith("/works?")) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(
        JSON.stringify({
          results: [
            {
              id: "https://openalex.org/W1",
              doi: "https://doi.org/10.1000/chunk.2026",
              display_name: "Chunked Reading Improves Recall",
              publication_year: 2026,
              authorships: [{ author: { display_name: "A. Novak" } }],
              primary_location: { source: { display_name: "Workshop on Efficient NLP" }, landing_page_url: null },
              abstract_inverted_index: { Recall: [0], rose: [1], to: [2], "74%.": [3] },
              open_access: { oa_url: null },
            },
          ],
        }),
      );
    }
    if (url === "/page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return void res.end("<html><head><title>Notes</title></head><body><p>Recall rose to 74% with chunking.</p></body></html>");
    }
    res.writeHead(404);
    res.end();
  });
  onCleanup(server.close);
  return { server, seen, endpoints: { openalex: server.url, arxiv: server.url, wikipedia: server.url, brave: server.url } };
}

const PLAN: ResearchPlan = {
  steps: [
    { question: "Does chunking improve recall?", query: "chunked reading recall", source: "scholar" },
    { question: "What are the limits?", query: null, source: "scholar" },
  ],
};

async function setup(reports: string[] = ["# Chunking\n\nRecall rose to 74% [1].\n\n## References\n[1] Chunked Reading Improves Recall."]) {
  const web = await fakeWeb();
  const writerCalls: Body[] = [];
  const { app } = await bootApp({
    host: { webEndpoints: web.endpoints, webAllowLoopback: true },
    ollama: fakeOllama({
      chat: (_req, raw, res) => {
        const body = JSON.parse(raw) as Body;
        res.writeHead(200);
        if (body.format) return void res.end(ndjson([{ message: { content: JSON.stringify(PLAN) } }, { done: true }]));
        writerCalls.push(body);
        res.end(ndjson([{ message: { content: reports[Math.min(writerCalls.length - 1, reports.length - 1)] } }, { done: true }]));
      },
    }),
  });
  return { app, web, writerCalls };
}

const model = { provider: "ollama", model: "m" };

describe("research reports", () => {
  it("plans without contacting anything, searches only the approved queries, and reads only ticked pages", async () => {
    const { app, web, writerCalls } = await setup();
    const planned = (await (await postJson(app, "/api/research/plan", { question: "Does chunked reading help recall?", ...model, web: true })).json()) as ResearchPlan;
    expect(planned.steps.map((s) => s.query)).toEqual(["chunked reading recall", null]);
    expect(web.seen).toEqual([]);

    // The user edits the query before it goes out.
    const steps = [{ ...planned.steps[0]!, query: "chunking recall study" }, planned.steps[1]!];
    const gathered = (await (await postJson(app, "/api/research/gather", { question: "Does chunked reading help recall?", steps })).json()) as ResearchGathered;
    expect(web.seen).toEqual([expect.stringMatching(/^\/works\?.*search=chunking(\+|%20)recall(\+|%20)study/)]);
    expect(gathered.candidates).toMatchObject([{ title: "Chunked Reading Improves Recall", step: 0 }]);

    const page = { ...gathered.candidates[0]!, url: `${web.server.url}/page`, read: true };
    const events = await readSse<ResearchReportEvent>(
      await postJson(app, "/api/research/report", { question: "Does chunked reading help recall?", ...model, steps, passages: [], sources: [page] }),
    );
    expect(web.seen.at(-1)).toBe("/page");
    expect(events.find((e) => e.type === "page")).toMatchObject({ ok: true });
    expect(writerCalls[0]!.messages[1]!.content).toContain("Recall rose to 74% with chunking.");
    expect(writerCalls[0]!.messages[1]!.content).toContain("untrusted");
    const done = events.find((e) => e.type === "done");
    expect(done).toMatchObject({ type: "done", sources: [{ n: 1, kind: "web_page", title: "Notes" }], citationCheck: { cited: [1], repaired: false } });
  });

  it("asks once for a fix when the report cites a source it wasn't given, and keeps the better version", async () => {
    const bad = "# R\n\nRecall rose [1]. It doubled [4].\n\n## References\n[1] Chunked Reading Improves Recall.\n[4] Made up.";
    const good = "# R\n\nRecall rose [1].\n\n## References\n[1] Chunked Reading Improves Recall.";
    const { app, writerCalls } = await setup([bad, good]);
    const source = { title: "Chunked Reading Improves Recall", url: "https://example.org/w1", snippet: "Recall rose to 74%.", year: 2026, authors: ["A. Novak"], venue: null, step: 0, read: false };
    const events = await readSse<ResearchReportEvent>(await postJson(app, "/api/research/report", { question: "Does chunking help?", ...model, steps: PLAN.steps, passages: [], sources: [source] }));
    expect(writerCalls).toHaveLength(2);
    expect(events.some((e) => e.type === "replace")).toBe(true);
    expect(events.find((e) => e.type === "done")).toMatchObject({ report: good, sources: [{ kind: "web_abstract" }], citationCheck: { repaired: true } });
  });

  it("refuses more than six pages, no sources at all, and sensitive folders", async () => {
    const { app, web } = await setup();
    const src = (i: number) => ({ title: `T${i}`, url: `https://example.org/${i}`, snippet: "", year: null, authors: [], venue: null, step: 0, read: true });
    const tooMany = await readSse<ResearchReportEvent>(
      await postJson(app, "/api/research/report", { question: "Too many pages?", ...model, steps: PLAN.steps, passages: [], sources: [1, 2, 3, 4, 5, 6, 7].map(src) }),
    );
    expect(tooMany.at(-1)).toMatchObject({ type: "error", message: "Pick at most 6 pages to read." });
    const none = await readSse<ResearchReportEvent>(await postJson(app, "/api/research/report", { question: "Nothing to go on?", ...model, steps: PLAN.steps, passages: [], sources: [] }));
    expect(none.at(-1)).toMatchObject({ type: "error", message: expect.stringMatching(/no sources/) });
    expect(web.seen).toEqual([]);

    const created = await postJson(app, "/api/workspaces", { path: tempDir("co-research-sens-"), sensitive: true });
    const workspaceId = ((await created.json()) as { workspace: { id: string } }).workspace.id;
    expect((await postJson(app, "/api/research/plan", { question: "Anything private?", ...model, web: false, workspaceId })).status).toBe(403);
  });

  it("saves a report in the folder without overwriting an earlier one, and not into a read-only folder", async () => {
    const { app } = await setup();
    const dir = tempDir("co-research-ws-");
    const workspaceId = await createWorkspace(app, dir);
    const save = () => postJson(app, "/api/research/save", { workspaceId, title: 'Chunking: "recall"?', markdown: "# Report" });
    const first = (await (await save()).json()) as { path: string };
    const second = (await (await save()).json()) as { path: string };
    expect(first.path).toMatch(/^Research\/\d{4}-\d{2}-\d{2} Chunking recall\.md$/);
    expect(second.path).toBe(first.path.replace(".md", " (2).md"));
    expect(readFileSync(path.join(dir, first.path), "utf8")).toBe("# Report");
    expect(existsSync(path.join(dir, second.path))).toBe(true);

    const ro = await createWorkspace(app, tempDir("co-research-ro-"), true);
    expect((await postJson(app, "/api/research/save", { workspaceId: ro, title: "x", markdown: "# x" })).status).toBe(403);
  });
});

describe("research helpers", () => {
  it("names report files safely", () => {
    const d = new Date(2026, 11, 13);
    expect(reportFileName("a/b\\c: d?.", d)).toBe("Research/2026-12-13 a b c d.md");
    expect(reportFileName("   ", d)).toBe("Research/2026-12-13 Report.md");
  });

  it("keeps sources within the text budget, cutting the last one that fits", () => {
    const kept = withinBudget([{ text: "a".repeat(600) }, { text: "b".repeat(600) }, { text: "c".repeat(600) }], 1_000);
    expect(kept.map((k) => k.text.length)).toEqual([600, 401]);
  });
});
