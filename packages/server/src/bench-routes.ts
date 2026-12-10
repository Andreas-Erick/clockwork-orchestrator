import { AppError, RunBenchBody, type BenchStreamEvent } from "@co/core";
import type { BenchService } from "./bench.ts";
import { openSse, readJsonBody, sendJson, type Route } from "./http.ts";

export function buildBenchRoutes(bench: BenchService): Route[] {
  return [
    {
      method: "GET",
      pattern: /^\/api\/bench\/cases$/,
      handler: async ({ res }) => sendJson(res, 200, { cases: bench.cases() }),
    },
    {
      method: "POST",
      pattern: /^\/api\/bench\/run$/,
      handler: async ({ req, res, signal, log }) => {
        const body = await readJsonBody(req, RunBenchBody);
        const sse = openSse<BenchStreamEvent>(res);
        try {
          await bench.run(body.provider, body.model, body.caseIds, sse.send, signal);
        } catch (err) {
          if (!signal.aborted) {
            const appErr = err instanceof AppError ? err : new AppError("internal", "Benchmark run failed.", { cause: err });
            log.error("bench_stream_failed", { err, code: appErr.code, provider: body.provider, model: body.model });
            sse.send({ type: "error", code: appErr.code, message: appErr.message });
          }
        } finally {
          sse.end();
        }
      },
    },
  ];
}
