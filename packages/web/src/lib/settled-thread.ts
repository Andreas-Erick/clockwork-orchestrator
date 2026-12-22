const WAIT_MS = 150;
const TRIES = 12;

/**
 * Loads a conversation whose reply was just stopped. The server notices the stop a moment after the browser does, and
 * until it has saved the reply the stored one is still "streaming" and mostly empty, so it is asked again for a while.
 */
export async function loadSettled<T extends { readonly messages: readonly { readonly status: string }[] }>(
  load: () => Promise<T>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  for (let tries = 1; ; tries++) {
    const thread = await load();
    if (thread.messages.at(-1)?.status !== "streaming" || tries >= TRIES) return thread;
    await wait(WAIT_MS);
  }
}
