import { AppError, type SendMessageBody, type StoredMessage } from "@co/core";
import type { ChatService, SendOptions } from "./chat.ts";
import type { Store } from "./store.ts";

/**
 * One answer from the app's own chat, for benches: the real pipeline, in a conversation that is deleted afterwards.
 * Never with the mailbox: a test about an email must not read the user's real ones.
 */
export async function answerInApp(deps: { readonly chat: ChatService; readonly store: Store }, body: SendMessageBody, options: Omit<SendOptions, "mail">, signal: AbortSignal): Promise<StoredMessage> {
  const { id } = deps.store.createConversation("Test question (removed when it finishes)");
  try {
    let message: StoredMessage | null = null;
    let failure = "The app gave no answer.";
    await deps.chat.send(
      id,
      body,
      (ev) => {
        if (ev.type === "done" && ev.message.status === "complete") message = ev.message;
        else if (ev.type === "error") failure = ev.message;
      },
      signal,
      { ...options, mail: false },
    );
    if (signal.aborted) throw new AppError("aborted", "Stopped.");
    if (message === null) throw new AppError("engine_error", failure);
    return message;
  } finally {
    deps.store.deleteConversation(id);
  }
}
