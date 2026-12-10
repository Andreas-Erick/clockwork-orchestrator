/**
 * The CLI server prints a one-time sign-in link: http://127.0.0.1:4317/#co_token=…
 * The fragment never reaches the server or its logs. The UI reads it once, trades it for the HttpOnly session cookie,
 * and removes it from the address bar and history.
 */
export function readSignInLink(hash: string): { token: string | null; rest: string } {
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const token = params.get("co_token")?.trim() || null;
  params.delete("co_token");
  const rest = params.toString();
  return { token, rest: rest ? `#${rest}` : "" };
}
