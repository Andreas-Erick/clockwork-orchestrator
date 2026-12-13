import { AppError, SuggestEditsBody, type SuggestEditsEvent } from "@co/core";
import type { EditsService } from "./edits.ts";
import { openSse, readJsonBody, type Route } from "./http.ts";

export function buildEditsRoutes(edits: EditsService): Route[] {
  return [
    {
      method: "POST",
      pattern: /^\/api\/edits\/suggest$/,
      handler: async ({ req, res, signal }) => {
        const body = await readJsonBody(req, SuggestEditsBody);
        const sse = openSse<SuggestEditsEvent>(res);
        try {
          await edits.suggest(body, (ev) => sse.send(ev), signal);
        } catch (err) {
          if (!signal.aborted) sse.send({ type: "error", code: err instanceof AppError ? err.code : "internal", message: err instanceof AppError ? err.message : "Suggesting edits failed." });
        } finally {
          sse.end();
        }
      },
    },
  ];
}
