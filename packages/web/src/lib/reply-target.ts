/**
 * Whether updates from an in-flight reply may touch the thread on screen. A reply belongs to one conversation;
 * once the user opens another (or starts a new one), its late events must not land there.
 *
 * - `viewId`: the conversation on screen (null for a fresh, unsaved thread).
 * - `replyId`: the reply's conversation (null until a first message creates it).
 * - `justCreatedId`: a conversation the first message just created, before the view has caught up to it.
 */
export function isReplyOnScreen(viewId: string | null, replyId: string | null, justCreatedId: string | null): boolean {
  if (viewId === replyId) return true;
  return viewId === null && replyId !== null && justCreatedId === replyId;
}
