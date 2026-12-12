/**
 * Two-step buttons ("Delete" → "Confirm delete") keep the confirm under the pointer, so the second click of a
 * double-click would land on it. A confirm counts only once this long has passed since arming (code-breaker CB-B5).
 */
export const CONFIRM_DELAY_MS = 400;

export const canConfirm = (armedAt: number, now: number): boolean => now - armedAt >= CONFIRM_DELAY_MS;
