import { AppError, CompareWritingBody, PreferenceBody, RunWritingBody, WritingCaseBody, type CompareStreamEvent, type WritingStreamEvent } from "@co/core";
import { openSse, readJsonBody, sendJson, SECURITY_HEADERS, type Route } from "./http.ts";
import type { WritingBenchService } from "./writing-bench.ts";

const ID = /^\/api\/writing\/cases\/([0-9a-f-]{36})$/;

export function buildWritingRoutes(bench: WritingBenchService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/writing\/cases$/, handler: async ({ res }) => sendJson(res, 200, { cases: bench.listCases() }) },
    {
      method: "POST",
      pattern: /^\/api\/writing\/cases$/,
      handler: async ({ req, res }) => sendJson(res, 201, { case: bench.createCase(await readJsonBody(req, WritingCaseBody)) }),
    },
    {
      method: "PUT",
      pattern: ID,
      handler: async ({ req, res, params }) => sendJson(res, 200, { case: bench.updateCase(params[0]!, await readJsonBody(req, WritingCaseBody)) }),
    },
    {
      method: "DELETE",
      pattern: ID,
      handler: async ({ res, params }) => {
        if (!bench.deleteCase(params[0]!)) throw new AppError("not_found", "That writing case doesn't exist.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/writing\/runs$/,
      handler: async ({ req, res, signal, log }) => {
        const body = await readJsonBody(req, RunWritingBody);
        const sse = openSse<WritingStreamEvent>(res);
        try {
          await bench.run(body, sse.send, signal);
        } catch (err) {
          if (!signal.aborted) {
            const appErr = err instanceof AppError ? err : new AppError("internal", "The writing run failed.", { cause: err });
            log.error("writing_run_failed", { err, code: appErr.code });
            sse.send({ type: "error", code: appErr.code, message: appErr.message });
          }
        } finally {
          sse.end();
        }
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/writing\/compare$/,
      handler: async ({ req, res, signal, log }) => {
        const body = await readJsonBody(req, CompareWritingBody);
        const sse = openSse<CompareStreamEvent>(res);
        try {
          await bench.compare(body, sse.send, signal);
        } catch (err) {
          if (!signal.aborted) {
            const appErr = err instanceof AppError ? err : new AppError("internal", "The comparison failed.", { cause: err });
            log.error("writing_compare_failed", { err, code: appErr.code });
            sse.send({ type: "error", code: appErr.code, message: appErr.message });
          }
        } finally {
          sse.end();
        }
      },
    },
    { method: "GET", pattern: /^\/api\/writing\/pair$/, handler: async ({ res }) => sendJson(res, 200, bench.nextPair()) },
    {
      method: "POST",
      pattern: /^\/api\/writing\/preferences$/,
      handler: async ({ req, res }) => sendJson(res, 201, bench.recordPreference(await readJsonBody(req, PreferenceBody))),
    },
    { method: "GET", pattern: /^\/api\/writing\/summary$/, handler: async ({ res }) => sendJson(res, 200, bench.summary()) },
  ];
}
