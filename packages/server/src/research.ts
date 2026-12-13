import {
  AppError,
  MAX_PAGES_TO_READ,
  dateContext,
  MAX_RESEARCH_STEPS,
  ResearchPlan,
  type ChatMessage,
  type ProviderId,
  type ReportSource,
  type ResearchCandidate,
  type ResearchGatherBody,
  type ResearchGathered,
  type ResearchPassage,
  type ResearchPlanBody,
  type ResearchReportBody,
  type ResearchReportEvent,
  type WorkspaceId,
} from "@co/core";
import { z } from "zod";
import { academicDirective, checkIeeeCitations, citationErrors, citationRepairPrompt, numberSources, type AcademicSource, type WebSourceText } from "./academic.ts";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import type { RagService } from "./rag.ts";
import type { EngineScheduler } from "./scheduler.ts";
import type { TaskStore } from "./task-store.ts";
import type { WebClient } from "./web-search.ts";

const KEEP_ALIVE = "15m";
const PLAN_TIMEOUT_MS = 120_000;
const REPORT_TIMEOUT_MS = 10 * 60_000;
const RESULTS_PER_SEARCH = 5;
/** Text of one page given to the writer, and of all sources together: room for the report in a 16K context. */
const PAGE_CHARS = 5_000;
const ABSTRACT_CHARS = 1_200;
const TOTAL_SOURCE_CHARS = 32_000;
const PASSAGES_PER_STEP = 4;

const PLAN_SCHEMA = (() => {
  const s = z.toJSONSchema(ResearchPlan) as Record<string, unknown>;
  delete s["$schema"];
  return s;
})();

export const REPORT_STRUCTURE =
  "Write a research report that answers the user's question. Start with a title line (# Title), then a short Summary of the answer. " +
  "Then one section (## heading) per sub-question, then ## Conclusions, which says plainly what the sources don't settle. " +
  "Base every claim on the numbered sources. Where sources disagree, say so and cite each side.";

export interface ResearchService {
  plan(body: ResearchPlanBody, signal: AbortSignal): Promise<ResearchPlan>;
  gather(body: ResearchGatherBody, signal: AbortSignal): Promise<ResearchGathered>;
  report(body: ResearchReportBody, emit: (ev: ResearchReportEvent) => void, signal: AbortSignal): Promise<void>;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

/** Keeps sources in order until the total text budget is spent; an item that doesn't fit is cut, later ones dropped. */
export function withinBudget<T extends { text: string }>(items: readonly T[], budget: number): T[] {
  const out: T[] = [];
  let left = budget;
  for (const item of items) {
    if (left <= 200) break;
    const text = item.text.length > left ? `${item.text.slice(0, left)}…` : item.text;
    out.push({ ...item, text });
    left -= text.length;
  }
  return out;
}

export function reportSourcesOf(sources: readonly AcademicSource[], readUrls: ReadonlySet<string>): ReportSource[] {
  return sources.map((s) => ({
    n: s.n,
    title: s.title ?? (s.kind === "web" ? hostOf(s.key) : (s.key.split("/").at(-1) ?? s.key)),
    location: s.key,
    kind: s.kind === "web" ? (readUrls.has(s.key) ? "web_page" : "web_abstract") : s.kind === "pdf" ? "pdf" : "file",
  }));
}

export function createResearchService(deps: {
  engines: EnginesService;
  scheduler: EngineScheduler;
  rag: RagService;
  web: WebClient;
  tasks: TaskStore;
  log: Logger;
}): ResearchService {
  function providerFor(ref: { provider: ProviderId; model: string }) {
    const provider = deps.engines.provider(ref.provider);
    if (!provider) throw new AppError("validation_failed", `Unknown engine "${ref.provider}".`);
    return provider;
  }

  function folderFor(workspaceId: WorkspaceId | undefined) {
    if (!workspaceId) return null;
    const ws = deps.tasks.getWorkspace(workspaceId);
    if (!ws) throw new AppError("not_found", "That folder doesn't exist.");
    if (ws.sensitive) throw new AppError("forbidden", "This folder is marked sensitive, so it isn't searched for reports.");
    return ws;
  }

  /** Streams one model call through the shared engine queue. */
  async function generate(
    ref: { provider: ProviderId; model: string },
    messages: readonly ChatMessage[],
    opts: { format?: Record<string, unknown>; maxTokens: number; timeoutMs: number; onText?: (delta: string) => void },
    signal: AbortSignal,
  ): Promise<string> {
    const provider = providerFor(ref);
    const caps = provider.capabilities(ref.model);
    return deps.scheduler.enqueue(
      ref.provider,
      ref.model,
      async () => {
        const callSignal = AbortSignal.any([signal, AbortSignal.timeout(opts.timeoutMs)]);
        let text = "";
        for await (const ev of provider.chat(
          {
            model: ref.model,
            messages,
            keepAlive: KEEP_ALIVE,
            numCtx: 16_384,
            maxTokens: opts.maxTokens,
            ...(opts.format ? { format: opts.format, temperature: 0 } : {}),
            ...(caps.thinking ? { think: false } : {}),
          },
          callSignal,
        )) {
          if (ev.type === "text") {
            text += ev.delta;
            opts.onText?.(ev.delta);
          }
        }
        return text;
      },
      { signal },
    );
  }

  return {
    async plan(body, signal) {
      folderFor(body.workspaceId);
      const system = [
        `Break the user's research question into 2 to ${MAX_RESEARCH_STEPS} sub-questions that together answer it. Keep each one specific.`,
        body.web
          ? "For each, give a short web search query (keywords, not a sentence) and a source: 'scholar' for papers, 'arxiv' for preprints, 'wikipedia' for background, 'web' for news or products. Use null as the query when the user's own files are enough."
          : "Set every query to null and every source to 'scholar': this research uses only the user's own files.",
        "Put no private details (names, emails, file contents) in a query: queries leave the computer.",
        dateContext(new Date()),
      ].join(" ");
      const raw = await generate(body, [{ role: "system", content: system }, { role: "user", content: body.question }], { format: PLAN_SCHEMA, maxTokens: 1_200, timeoutMs: PLAN_TIMEOUT_MS }, signal);
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        throw new AppError("engine_error", "The model didn't return a usable plan. Try again, or pick a larger model.");
      }
      const parsed = ResearchPlan.safeParse(json);
      if (!parsed.success) throw new AppError("engine_error", "The model's plan didn't have usable sub-questions. Try again, or pick a larger model.");
      const available = new Set(deps.web.sources());
      return {
        steps: parsed.data.steps.map((s) => ({
          ...s,
          query: body.web ? s.query : null,
          // A source that isn't set up (general web without a Brave key) falls back to papers.
          source: available.has(s.source) ? s.source : "scholar",
        })),
      };
    },

    async gather(body, signal) {
      const ws = folderFor(body.workspaceId);
      const problems: string[] = [];
      const candidates: ResearchCandidate[] = [];
      const seenUrls = new Set<string>();
      const passages: ResearchPassage[] = [];
      const seenPassages = new Set<string>();
      const available = new Set(deps.web.sources());
      for (const [i, step] of body.steps.entries()) {
        if (ws) {
          const found = await deps.rag.retrieve(ws.id, step.question, signal).catch((err: unknown) => {
            if (signal.aborted) throw err;
            problems.push(`Searching your folder for "${step.question}" failed.`);
            return null;
          });
          for (const p of found?.passages.slice(0, PASSAGES_PER_STEP) ?? []) {
            const key = `${p.source}\n${p.content.slice(0, 200)}`;
            if (seenPassages.has(key)) continue;
            seenPassages.add(key);
            passages.push({ source: p.source.slice(0, 1_000), header: p.header.slice(0, 2_000), content: p.content.slice(0, 8_000) });
          }
        }
        if (step.query === null) continue;
        if (!available.has(step.source)) {
          problems.push(`The ${step.source} source isn't set up, so "${step.query}" wasn't searched.`);
          continue;
        }
        try {
          // The query goes out exactly as the user approved it.
          const results = await deps.web.search(step.source, step.query, RESULTS_PER_SEARCH, signal);
          for (const r of results) {
            if (seenUrls.has(r.url)) continue;
            seenUrls.add(r.url);
            candidates.push({
              title: r.title.slice(0, 500),
              url: r.url,
              snippet: r.snippet.slice(0, 4_000),
              year: r.year,
              authors: r.authors.slice(0, 20).map((a) => a.slice(0, 200)),
              venue: r.venue?.slice(0, 300) ?? null,
              step: i,
            });
          }
        } catch (err) {
          if (signal.aborted) throw err;
          problems.push(`The search "${step.query}" failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      deps.log.info("research_gathered", { steps: body.steps.length, candidates: candidates.length, passages: passages.length, problems: problems.length });
      return { candidates, passages, problems };
    },

    async report(body, emit, signal) {
      const toRead = body.sources.filter((s) => s.read);
      if (toRead.length > MAX_PAGES_TO_READ) throw new AppError("validation_failed", `Pick at most ${MAX_PAGES_TO_READ} pages to read.`);
      if (body.passages.length === 0 && body.sources.length === 0) throw new AppError("validation_failed", "There are no sources to write from. Search again, or pick a folder.");

      const web: WebSourceText[] = [];
      const readUrls = new Set<string>();
      for (const s of body.sources) {
        const abstract = { title: s.title, url: s.url, text: [s.authors.slice(0, 3).join(", "), s.year, s.venue].filter(Boolean).join(" · ") + (s.snippet ? `\n${s.snippet.slice(0, ABSTRACT_CHARS)}` : "") };
        if (!s.read) {
          web.push(abstract);
          continue;
        }
        emit({ type: "stage", label: `Reading ${hostOf(s.url)}…` });
        try {
          const page = await deps.web.read(s.url, signal);
          readUrls.add(s.url);
          web.push({ title: page.title ?? s.title, url: s.url, text: page.text.slice(0, PAGE_CHARS) });
          emit({ type: "page", url: s.url, ok: true, detail: `${page.text.length.toLocaleString("en-US")} characters` });
        } catch (err) {
          if (signal.aborted) throw err;
          // Fall back to the abstract, and say so.
          web.push(abstract);
          emit({ type: "page", url: s.url, ok: false, detail: err instanceof Error ? err.message : String(err) });
        }
      }

      const local = withinBudget(
        body.passages.map((p) => ({ ...p, text: p.content })),
        Math.floor(TOTAL_SOURCE_CHARS / 2),
      ).map((p) => ({ source: p.source, header: p.header, content: p.text }));
      const usedLocal = local.reduce((n, p) => n + p.content.length, 0);
      const { sources, passagesBlock } = numberSources(local, undefined, withinBudget(web, TOTAL_SOURCE_CHARS - usedLocal));

      const steps = body.steps.map((s, i) => `${i + 1}. ${s.question}`).join("\n");
      const messages: ChatMessage[] = [
        { role: "system", content: `${REPORT_STRUCTURE} ${dateContext(new Date())}\n\n${academicDirective(sources)}` },
        { role: "user", content: `${passagesBlock}\n\nResearch question: ${body.question}\n\nSub-questions:\n${steps}` },
      ];
      emit({ type: "stage", label: "Writing the report…" });
      let report = (await generate(body, messages, { maxTokens: 4_000, timeoutMs: REPORT_TIMEOUT_MS, onText: (delta) => emit({ type: "text", delta }) }, signal)).trim();
      if (!report) throw new AppError("engine_error", "The model returned an empty report. Try again, or pick a larger model.");

      let check = checkIeeeCitations(report, sources);
      let repaired = false;
      const errors = citationErrors(check);
      if (errors.length > 0) {
        emit({ type: "stage", label: `Fixing ${errors.length} citation problem${errors.length === 1 ? "" : "s"}…` });
        const fixed = (await generate(body, [...messages, { role: "assistant", content: report }, { role: "user", content: citationRepairPrompt(check, sources) }], { maxTokens: 4_000, timeoutMs: REPORT_TIMEOUT_MS }, signal)).trim();
        const second = fixed ? checkIeeeCitations(fixed, sources) : null;
        if (second && citationErrors(second).length < errors.length) {
          report = fixed;
          check = second;
          repaired = true;
          emit({ type: "replace", text: report });
        }
      }
      deps.log.info("research_report_written", { sources: sources.length, pagesRead: readUrls.size, citations: check.citationCount, problems: check.problems.length, repaired });
      emit({
        type: "done",
        report,
        sources: reportSourcesOf(sources, readUrls),
        citationCheck: {
          citationCount: check.citationCount,
          cited: [...check.cited],
          problems: check.problems.map((p) => ({ severity: p.severity, detail: p.detail })),
          repaired,
        },
      });
    },
  };
}
