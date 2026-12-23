import { AppError, MakeQuizBody, QuizOverview, QuizReviewBody, type QuizEvent } from "@co/core";
import { MAX_MESSAGE_BODY_BYTES, SECURITY_HEADERS, openSse, readJsonBody, sendJson, type Route } from "./http.ts";
import type { QuizService } from "./quiz.ts";

const UUID = /^[0-9a-f-]{36}$/;

export function buildQuizRoutes(quiz: QuizService): Route[] {
  return [
    { method: "GET", pattern: /^\/api\/quizzes$/, handler: async ({ res }) => sendJson(res, 200, QuizOverview.parse(quiz.overview())) },
    {
      method: "GET",
      pattern: /^\/api\/quizzes\/due$/,
      handler: async ({ res, url }) => {
        const deck = url.searchParams.get("deck");
        if (deck !== null && !UUID.test(deck)) throw new AppError("validation_failed", "That isn't a quiz.");
        sendJson(res, 200, { items: quiz.due(deck ?? undefined) });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/quizzes$/,
      handler: async ({ req, res, signal, log }) => {
        const body = await readJsonBody(req, MakeQuizBody, MAX_MESSAGE_BODY_BYTES);
        const sse = openSse<QuizEvent>(res);
        try {
          await quiz.make(body, sse.send, signal);
        } catch (err) {
          if (!signal.aborted) {
            const appErr = err instanceof AppError ? err : new AppError("internal", "Making the quiz failed.", { cause: err });
            log.warn("quiz_failed", { err, code: appErr.code });
            sse.send({ type: "error", code: appErr.code, message: appErr.message });
          }
        } finally {
          sse.end();
        }
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/quizzes\/items\/([0-9a-f-]{36})\/review$/,
      handler: async ({ req, res, params }) => {
        quiz.review(params[0]!, (await readJsonBody(req, QuizReviewBody)).mark);
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/quizzes\/items\/([0-9a-f-]{36})$/,
      handler: async ({ res, params }) => {
        if (!quiz.removeItem(params[0]!)) throw new AppError("not_found", "That question was already removed.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "DELETE",
      pattern: /^\/api\/quizzes\/([0-9a-f-]{36})$/,
      handler: async ({ res, params }) => {
        if (!quiz.removeDeck(params[0]!)) throw new AppError("not_found", "That quiz was already removed.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
  ];
}
