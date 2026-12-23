import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ChatAttachment,
  CognitiveEffort,
  Conversation,
  ConversationDocument,
  ConversationId,
  MailLookup,
  PalCallSummary,
  ProviderId,
  RagCitation,
  StoredMessage,
  UsageStats,
} from "@co/core";
import { ApiError, api, streamMessage } from "../api/client.ts";
import { createDeltaBatcher } from "../lib/delta-batcher.ts";
import { isReplyOnScreen } from "../lib/reply-target.ts";
import { loadSettled } from "../lib/settled-thread.ts";

export type DraftPhase = "sending" | "queued" | "loading" | "streaming";

export interface Draft {
  readonly phase: DraftPhase;
  readonly queuePosition: number;
  readonly content: string;
  readonly thinking: string;
  readonly usage: UsageStats | null;
  readonly palCalls: readonly PalCallSummary[];
  readonly mailLookups: readonly MailLookup[];
  readonly ragCitations: readonly RagCitation[];
  readonly ragMode: "fts5" | "hybrid" | null;
  readonly verificationNote: string | null;
  readonly startedAt: number;
}

export type ThreadLoad = { status: "idle" } | { status: "loading" } | { status: "ready" } | { status: "error"; message: string };

export interface ThreadState {
  readonly conversation: Conversation | null;
  readonly messages: readonly StoredMessage[];
  /** The document this conversation keeps until it is removed. */
  readonly document: ConversationDocument | null;
  readonly draft: Draft | null;
  readonly load: ThreadLoad;
  readonly sendError: string | null;
  /** Advice from the server about the current reply, e.g. predicted GPU memory overflow. */
  readonly notice: string | null;
}

export interface SendTarget {
  readonly provider: ProviderId;
  readonly model: string;
  readonly effort: CognitiveEffort;
  readonly verifyCode: boolean;
  readonly writingMode?: "academic_ieee" | undefined;
  readonly workspaceId?: string | undefined;
  readonly skillId?: string | undefined;
  readonly attachment?: ChatAttachment | undefined;
}

const EMPTY_THREAD: ThreadState = { conversation: null, messages: [], document: null, draft: null, load: { status: "idle" }, sendError: null, notice: null };

export function useThread(conversationId: ConversationId | null, onConversationCreated: (c: Conversation) => void, onChanged: () => void) {
  const [state, setState] = useState<ThreadState>(EMPTY_THREAD);
  const streamAbort = useRef<AbortController | null>(null);
  const skipNextLoad = useRef<ConversationId | null>(null);
  /** The conversation on screen, and the one the in-flight reply belongs to (null until it is created). */
  const viewId = useRef<ConversationId | null>(conversationId);
  const streamConvId = useRef<ConversationId | null>(null);

  const reload = useCallback(
    async (id: ConversationId, signal?: AbortSignal) => {
      setState((s) => ({ ...s, load: { status: "loading" } }));
      try {
        const res = await api.messages(id, signal);
        setState((s) => ({ ...s, conversation: res.conversation, messages: res.messages, document: res.document, load: { status: "ready" } }));
      } catch (err) {
        if (signal?.aborted) return;
        setState((s) => ({ ...s, load: { status: "error", message: err instanceof ApiError ? err.message : "Couldn't load this conversation." } }));
      }
    },
    [],
  );

  useEffect(() => {
    viewId.current = conversationId;
    // The conversation a first message just created: its reply is already streaming into this state.
    if (conversationId && skipNextLoad.current === conversationId) {
      skipNextLoad.current = null;
      return;
    }
    // Leaving a thread stops its reply (the server saves what arrived as "aborted"). Letting it run on would
    // stream one conversation's reply into another's view and send the next message under the wrong history.
    if (streamAbort.current && streamConvId.current !== conversationId) streamAbort.current.abort();
    if (!conversationId) {
      setState(EMPTY_THREAD);
      return;
    }
    const ac = new AbortController();
    void reload(conversationId, ac.signal);
    return () => ac.abort();
  }, [conversationId, reload]);

  useEffect(() => () => streamAbort.current?.abort(), []);

  const stop = useCallback(() => streamAbort.current?.abort(), []);

  const send = useCallback(
    async (content: string, target: SendTarget) => {
      if (streamAbort.current) return false; // one reply at a time per thread (double-submit lock)
      const ac = new AbortController();
      streamAbort.current = ac;
      const previewContent = target.attachment
        ? `${content}\n\n[Attached: ${target.attachment.name}]`
        : content;
      setState((s) => ({
        ...s,
        sendError: null,
        notice: null,
        draft: {
          phase: "sending",
          queuePosition: 0,
          content: "",
          thinking: "",
          usage: null,
          palCalls: [],
          mailLookups: [],
          ragCitations: [],
          ragMode: null,
          verificationNote: null,
          startedAt: Date.now(),
        },
        messages: [
          ...s.messages,
          {
            // Optimistic placeholder until the server echoes the stored message (ids are branded types).
            id: "pending-user" as StoredMessage["id"],
            conversationId: (conversationId ?? "pending") as ConversationId,
            role: "user",
            content: previewContent,
            thinking: null,
            provider: null,
            model: null,
            status: "complete",
            usage: null,
            error: null,
            createdAt: new Date().toISOString(),
          } satisfies StoredMessage,
        ],
      }));
      let accepted = false;
      let failure: string | null = null;
      // Tokens arrive at 50-150 Hz; commit them at most once per animation frame (see delta-batcher.ts).
      // Every update from this reply goes through here, so nothing lands in a conversation the user has since left.
      let replyConvId: ConversationId | null = conversationId;
      // On screen: the view shows this reply's conversation, or it was just created and the view hasn't caught up
      // yet (skipNextLoad still holds its id until the view effect consumes it).
      const onScreen = () => isReplyOnScreen(viewId.current, replyConvId, skipNextLoad.current);
      const setReplyState = (update: (s: ThreadState) => ThreadState) => setState((s) => (onScreen() ? update(s) : s));
      const deltas = createDeltaBatcher((text, thinking) =>
        setReplyState((s) =>
          s.draft ? { ...s, draft: { ...s.draft, phase: "streaming", content: s.draft.content + text, thinking: s.draft.thinking + thinking } } : s,
        ),
      );
      streamConvId.current = conversationId;
      try {
        let id = conversationId;
        if (!id) {
          const { conversation } = await api.createConversation();
          id = conversation.id;
          replyConvId = id;
          streamConvId.current = id;
          skipNextLoad.current = id;
          setState((s) => ({ ...s, conversation }));
          onConversationCreated(conversation);
        }
        const convId: ConversationId = id;
        await streamMessage(
          id,
          {
            content,
            provider: target.provider,
            model: target.model,
            effort: target.effort,
            verifyCode: target.verifyCode,
            ...(target.writingMode ? { writingMode: target.writingMode } : {}),
            ...(target.workspaceId ? { workspaceId: target.workspaceId } : {}),
            ...(target.skillId ? { skillId: target.skillId } : {}),
            ...(target.attachment ? { attachment: target.attachment } : {}),
          },
          (ev) => {
            if (ev.type === "text" || ev.type === "thinking") {
              deltas.push(ev.type, ev.delta);
              return;
            }
            deltas.flush();
            if (ev.type === "accepted") accepted = true;
            if (ev.type === "error") failure = ev.message;
            setReplyState((s) => {
              const d = s.draft;
              switch (ev.type) {
                case "accepted":
                  return {
                    ...s,
                    ...(target.attachment ? { document: { name: target.attachment.name, chars: target.attachment.content.length, addedAt: ev.userMessage.createdAt } } : {}),
                    messages: s.messages.map((m) => (m.id === ("pending-user" as string) ? ev.userMessage : m)),
                  };
                case "queued":
                  return d ? { ...s, draft: { ...d, phase: "queued", queuePosition: ev.position } } : s;
                case "notice":
                  return { ...s, notice: ev.message };
                case "started":
                  return d ? { ...s, draft: { ...d, phase: "loading", queuePosition: 0 } } : s;
                case "pal":
                  return d ? { ...s, draft: { ...d, phase: "streaming", palCalls: [...d.palCalls, ev.call] } } : s;
                case "mail":
                  return d ? { ...s, draft: { ...d, phase: "streaming", mailLookups: [...d.mailLookups, ev.lookup] } } : s;
                case "rag":
                  return d ? { ...s, draft: { ...d, ragMode: ev.mode, ragCitations: ev.citations } } : s;
                case "verification":
                  return d ? { ...s, draft: { ...d, verificationNote: ev.detail } } : s;
                case "usage":
                  return d ? { ...s, draft: { ...d, usage: ev.usage } } : s;
                case "done":
                  return { ...s, draft: null, messages: [...s.messages, ev.message] };
                case "error":
                  return { ...s, draft: null };
              }
            });
          },
          ac.signal,
        );
        deltas.flush();
        if ((ac.signal.aborted || failure !== null) && viewId.current === convId) {
          // The draft stays on screen until the saved reply can take its place.
          const saved = await loadSettled(() => api.messages(convId)).catch((err: unknown) => (err instanceof ApiError ? err.message : "Couldn't load this conversation."));
          setReplyState((s) => ({
            ...s,
            draft: null,
            sendError: accepted ? null : failure,
            ...(typeof saved === "string"
              ? { load: { status: "error", message: saved } }
              : { conversation: saved.conversation, messages: saved.messages, document: saved.document, load: { status: "ready" } }),
          }));
        }
        // A message the server took is in the chat, with its error and "Try again": it isn't unsent.
        return accepted || failure === null;
      } catch (err) {
        setReplyState((s) => ({
          ...s,
          draft: null,
          messages: s.messages.filter((m) => m.id !== ("pending-user" as string)),
          sendError: err instanceof ApiError ? err.message : "The message couldn't be sent.",
        }));
        return accepted;
      } finally {
        deltas.discard();
        streamAbort.current = null;
        streamConvId.current = null;
        onChanged();
      }
    },
    [conversationId, onConversationCreated, onChanged],
  );

  const dismissError = useCallback(() => setState((s) => ({ ...s, sendError: null })), []);

  const removeDocument = useCallback(async () => {
    if (!conversationId) return;
    try {
      await api.removeDocument(conversationId);
      setState((s) => (s.conversation?.id === conversationId ? { ...s, document: null } : s));
    } catch (err) {
      setState((s) => ({ ...s, sendError: err instanceof ApiError ? err.message : "Couldn't remove the document." }));
    }
  }, [conversationId]);

  return { state, send, stop, reload, dismissError, removeDocument };
}
