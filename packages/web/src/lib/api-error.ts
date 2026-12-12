import type { ErrorEnvelope } from "@co/core";

/**
 * The text to show for a server error. The server keeps each field's own message ("That doesn't look like the key ID
 * from Google…") in fieldErrors and a generic line in message; the specific one tells the user what to fix (CB-A2).
 */
export function errorMessageOf(env: ErrorEnvelope): string {
  const first = Object.values(env.fieldErrors ?? {})
    .flat()
    .find((m) => m.trim().length > 0);
  return first ?? env.message;
}
