import { z } from "zod";
import { WorkspaceId } from "./delegation.ts";
import { ClaimCheckSummary, ProviderId } from "./schemas.ts";

/**
 * Research reports (ADR-0017): a question becomes a few sub-questions, each answered from the user's folder and,
 * when they choose, from web searches they approve one by one. The model then writes a report with IEEE numbered
 * citations, checked against the sources it was given. Three requests, so the user sees and edits what leaves the
 * machine (the search queries, then the pages to open) before it does.
 */

export const ResearchSearchSource = z.enum(["scholar", "arxiv", "wikipedia", "web"]);
export type ResearchSearchSource = z.infer<typeof ResearchSearchSource>;

export const MAX_RESEARCH_STEPS = 5;
export const MAX_PAGES_TO_READ = 6;

export const ResearchStep = z.strictObject({
  question: z.string().trim().min(3).max(400),
  /** The web search for this sub-question, exactly as it will be sent; null for folder-only. */
  query: z.string().trim().min(2).max(300).nullable(),
  source: ResearchSearchSource,
});
export type ResearchStep = z.infer<typeof ResearchStep>;

const ModelPick = { provider: ProviderId, model: z.string().min(1).max(200) };

export const ResearchPlanBody = z.strictObject({
  question: z.string().trim().min(5, "Ask a question of a few words").max(2_000),
  ...ModelPick,
  /** Folder to search (must be indexed). */
  workspaceId: WorkspaceId.optional(),
  /** Whether the plan may suggest web searches. Nothing is sent until the gather step. */
  web: z.boolean(),
});
export type ResearchPlanBody = z.infer<typeof ResearchPlanBody>;

export const ResearchPlan = z.strictObject({ steps: z.array(ResearchStep).min(1).max(MAX_RESEARCH_STEPS) });
export type ResearchPlan = z.infer<typeof ResearchPlan>;

export const ResearchGatherBody = z.strictObject({
  question: z.string().trim().min(5).max(2_000),
  workspaceId: WorkspaceId.optional(),
  /** The steps as the user approved them: each non-null query is sent once to its source. */
  steps: z.array(ResearchStep).min(1).max(MAX_RESEARCH_STEPS),
});
export type ResearchGatherBody = z.infer<typeof ResearchGatherBody>;

/** A found web source: its abstract or snippet is usable as is; the page itself is opened only if the user ticks it. */
export const ResearchCandidate = z.strictObject({
  title: z.string().max(500),
  url: z.string().url().max(2_000),
  snippet: z.string().max(4_000),
  year: z.number().int().nullable(),
  authors: z.array(z.string().max(200)).max(20),
  venue: z.string().max(300).nullable(),
  step: z.number().int().min(0).max(MAX_RESEARCH_STEPS - 1),
});
export type ResearchCandidate = z.infer<typeof ResearchCandidate>;

/** A passage from the user's folder (RAG), with its file path, and #page=N for PDFs. */
export const ResearchPassage = z.strictObject({ source: z.string().max(1_000), header: z.string().max(2_000), content: z.string().max(8_000) });
export type ResearchPassage = z.infer<typeof ResearchPassage>;

export const ResearchGathered = z.strictObject({
  candidates: z.array(ResearchCandidate),
  passages: z.array(ResearchPassage),
  /** Searches that failed, in plain words; the rest still count. */
  problems: z.array(z.string()),
});
export type ResearchGathered = z.infer<typeof ResearchGathered>;

/** After the first search: which parts the sources found so far don't answer (one extra round, never more). */
export const ResearchGapsBody = z.strictObject({
  question: z.string().trim().min(5).max(2_000),
  ...ModelPick,
  steps: z.array(ResearchStep).min(1).max(MAX_RESEARCH_STEPS),
  candidates: z.array(ResearchCandidate).max(60),
  passages: z.array(ResearchPassage).max(40),
});
export type ResearchGapsBody = z.infer<typeof ResearchGapsBody>;

export const ResearchGap = z.strictObject({
  step: z.number().int().min(0).max(MAX_RESEARCH_STEPS - 1),
  status: z.enum(["partly", "not"]),
  /** A new search to suggest. Nothing is sent until the user approves it. */
  query: z.string().min(2).max(300),
  source: ResearchSearchSource,
});
export type ResearchGap = z.infer<typeof ResearchGap>;
export const ResearchGaps = z.strictObject({ gaps: z.array(ResearchGap) });
export type ResearchGaps = z.infer<typeof ResearchGaps>;

export const ResearchReportBody = z.strictObject({
  question: z.string().trim().min(5).max(2_000),
  ...ModelPick,
  steps: z.array(ResearchStep).min(1).max(MAX_RESEARCH_STEPS),
  passages: z.array(ResearchPassage).max(40),
  /** Web sources to use: by abstract, or opened and read in full when `read` is true. */
  sources: z.array(ResearchCandidate.extend({ read: z.boolean() })).max(60),
  /** Experimental: write each section from its own passages, then the summary from the finished sections. */
  sectioned: z.boolean().default(false),
});
export type ResearchReportBody = z.input<typeof ResearchReportBody>;

export const ReportSource = z.strictObject({
  n: z.number().int().positive(),
  title: z.string(),
  /** Folder path or web address. */
  location: z.string(),
  kind: z.enum(["file", "pdf", "web_page", "web_abstract"]),
});
export type ReportSource = z.infer<typeof ReportSource>;

export const ResearchCitationCheck = z.strictObject({
  citationCount: z.number().int().nonnegative(),
  cited: z.array(z.number().int()),
  problems: z.array(z.strictObject({ severity: z.enum(["error", "warning"]), detail: z.string() })),
  repaired: z.boolean(),
});

/** Server-sent events while a report is written. */
export const ResearchReportEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("stage"), label: z.string() }),
  z.strictObject({ type: z.literal("page"), url: z.string(), ok: z.boolean(), detail: z.string() }),
  z.strictObject({ type: z.literal("text"), delta: z.string() }),
  /** The reply was replaced by a corrected one (citation repair). */
  z.strictObject({ type: z.literal("replace"), text: z.string() }),
  z.strictObject({ type: z.literal("done"), report: z.string(), sources: z.array(ReportSource), citationCheck: ResearchCitationCheck, claimCheck: ClaimCheckSummary.nullable() }),
  z.strictObject({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);
export type ResearchReportEvent = z.infer<typeof ResearchReportEvent>;

export const SaveReportBody = z.strictObject({
  workspaceId: WorkspaceId,
  title: z.string().trim().min(1).max(200),
  markdown: z.string().min(1).max(400_000),
});
export type SaveReportBody = z.infer<typeof SaveReportBody>;

/** A file name for a saved report: "Research/2026-12-13 Chunked reading and recall.md". */
export function reportFileName(title: string, date: Date): string {
  const clean = title
    .replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 80)
    .trim();
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return `Research/${day} ${clean || "Report"}.md`;
}
