import { z } from "zod";
import {
  AppError,
  ChatSearchQuery,
  ClaimVerdictBody,
  ConversationId,
  CreateConversationBody,
  ListQuery,
  ProviderId,
  SendMessageBody,
  recommendCatalogForGpu,
  type ChatStreamEvent,
  type EngineStatus,
} from "@co/core";
import type { ChatService } from "./chat.ts";
import type { ServerConfig } from "./config.ts";
import type { EnginesService } from "./engines.ts";
import { MAX_MESSAGE_BODY_BYTES, SECURITY_HEADERS, SESSION_COOKIE, isAuthenticated, openSse, parseOrThrow, readJsonBody, sendJson, tokenMatches, type Route } from "./http.ts";
import type { Regulator } from "./regulator.ts";
import type { Store } from "./store.ts";

const ID = "([0-9a-fA-F-]{36})";
const RenameBody = z.strictObject({ title: z.string().trim().min(1).max(200) });
const SessionBody = z.strictObject({ token: z.string().min(1).max(500) });

export function buildRoutes(deps: { store: Store; engines: EnginesService; chat: ChatService; regulator: Regulator; config: ServerConfig; version: string }): Route[] {
  const { store, engines, chat, config } = deps;
  const conversationId = (raw: string | undefined) => parseOrThrow(ConversationId, raw);
  const requireConversation = (raw: string | undefined) => {
    const id = conversationId(raw);
    const conv = store.getConversation(id);
    if (!conv) throw new AppError("not_found", "That conversation doesn't exist (it may have been deleted).");
    return conv;
  };

  return [
    {
      method: "GET",
      pattern: /^\/api\/health$/,
      public: true,
      handler: async ({ res }) => sendJson(res, 200, { ok: true, version: deps.version }),
    },
    {
      method: "GET",
      pattern: /^\/api\/session$/,
      public: true,
      handler: async ({ req, res }) => sendJson(res, 200, { authRequired: Boolean(config.token), authenticated: isAuthenticated(req, config) }),
    },
    {
      method: "POST",
      pattern: /^\/api\/session$/,
      public: true,
      handler: async ({ req, res }) => {
        const { token } = await readJsonBody(req, SessionBody);
        if (!config.token || !tokenMatches(config.token, token)) throw new AppError("unauthenticated", "That token isn't right.");
        res.writeHead(204, {
          ...SECURITY_HEADERS,
          "set-cookie": `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`,
        });
        res.end();
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/engines$/,
      handler: async ({ res, url, signal }) => {
        const scan = url.searchParams.get("refresh") === "1" || engines.lastScan().length === 0 ? await engines.rescan(signal) : engines.lastScan();
        sendJson(res, 200, { engines: scan });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/catalog$/,
      handler: async ({ res, signal }) => {
        const st = await engines.status(signal);
        const installed = engines.lastScan().flatMap((e) => e.models.map((m) => m.id));
        sendJson(res, 200, { items: recommendCatalogForGpu(st.gpu?.totalMb ?? null, installed) });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/engines\/co-tenancy$/,
      handler: async ({ res, signal }) => {
        const result = await engines.applyCoTenancyShield(signal);
        sendJson(res, 200, result);
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/engines\/([a-zA-Z]+)\/start$/,
      handler: async ({ res, params, signal }) => {
        const id = parseOrThrow(ProviderId, params[0]);
        sendJson(res, 200, { engines: await engines.start(id, signal) });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/engine\/stream$/,
      handler: async ({ res, signal }) => {
        const sse = openSse<EngineStatus>(res);
        const unsubscribe = engines.subscribe((status) => sse.send(status));
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        unsubscribe();
        sse.end();
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/conversations$/,
      handler: async ({ res, url }) => {
        const q = parseOrThrow(ListQuery, Object.fromEntries(url.searchParams));
        const items = store.listConversations(q.limit, q.before);
        sendJson(res, 200, { conversations: items, nextBefore: items.length === q.limit ? items.at(-1)?.updatedAt ?? null : null });
      },
    },
    {
      method: "GET",
      pattern: /^\/api\/conversations\/search$/,
      handler: async ({ res, url }) => {
        const { q } = parseOrThrow(ChatSearchQuery, Object.fromEntries(url.searchParams));
        sendJson(res, 200, { hits: store.searchConversations(q) });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/conversations$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, CreateConversationBody);
        sendJson(res, 201, { conversation: store.createConversation(body.title || "New conversation") });
      },
    },
    {
      method: "PATCH",
      pattern: new RegExp(`^/api/conversations/${ID}$`),
      handler: async ({ req, res, params }) => {
        const conv = requireConversation(params[0]);
        const { title } = await readJsonBody(req, RenameBody);
        sendJson(res, 200, { conversation: store.renameConversation(conv.id, title) });
      },
    },
    {
      method: "DELETE",
      pattern: new RegExp(`^/api/conversations/${ID}$`),
      handler: async ({ res, params }) => {
        const id = conversationId(params[0]);
        if (!store.deleteConversation(id)) throw new AppError("not_found", "That conversation doesn't exist.");
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "GET",
      pattern: new RegExp(`^/api/conversations/${ID}/messages$`),
      handler: async ({ res, params }) => {
        const conv = requireConversation(params[0]);
        sendJson(res, 200, { conversation: conv, messages: store.listMessages(conv.id), document: store.documentInfo(conv.id) });
      },
    },
    {
      method: "POST",
      pattern: /^\/api\/claim-verdicts$/,
      handler: async ({ req, res }) => {
        const body = await readJsonBody(req, ClaimVerdictBody);
        const message = store.getMessage(body.messageId);
        const claim = message?.receipt?.claimCheck?.claims.find((c) => c.claim === body.claim);
        if (!message?.provider || !message.model || !claim) throw new AppError("not_found", "That statement isn't part of a checked reply.");
        deps.regulator.recordClaimVerdict({ messageId: message.id, claim: claim.claim, provider: message.provider, model: message.model, probability: claim.probability, supported: body.supported });
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "DELETE",
      pattern: new RegExp(`^/api/conversations/${ID}/document$`),
      handler: async ({ res, params }) => {
        store.removeDocument(requireConversation(params[0]).id);
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
      },
    },
    {
      method: "POST",
      pattern: new RegExp(`^/api/conversations/${ID}/messages$`),
      handler: async ({ req, res, params, signal, log }) => {
        const conv = requireConversation(params[0]);
        const body = await readJsonBody(req, SendMessageBody, MAX_MESSAGE_BODY_BYTES);
        const sse = openSse<ChatStreamEvent>(res);
        try {
          await chat.send(conv.id, body, sse.send, signal);
        } catch (err) {
          const appErr = err instanceof AppError ? err : new AppError("internal", "Something went wrong on the server.", { cause: err });
          // The SSE response is already 200, so the HTTP layer's error log never sees this failure.
          if (!signal.aborted) log.error("chat_stream_failed", { err, code: appErr.code, conversationId: conv.id, provider: body.provider, model: body.model });
          sse.send({ type: "error", code: appErr.code, message: appErr.message });
        } finally {
          sse.end();
        }
      },
    },
  ];
}
