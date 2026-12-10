# ADR-0001: Loopback-only server with Host, Origin and Fetch-Metadata checks and a token

Status: Accepted · Date: 2026-12-10

## Context

The server can edit files and run commands in a workspace. It listens
on `127.0.0.1`, but "only localhost" is not a trust boundary: any web
page open in the user's browser can send requests to
`http://127.0.0.1:4317`, a DNS-rebinding page can make its own origin
resolve there, and any other local process can connect.

## Options considered

1. **CORS headers only.** Stops cross-origin *reads*, not simple
   cross-site *writes*, and does nothing against DNS rebinding,
   because the rebinding page is same-origin from the browser's view.
2. **No auth on loopback.** Simplest, but any local process or browser
   tab could reach file-editing tools.
3. **Layered checks on every request plus a token.** Chosen.

## Decision

[`packages/server/src/http.ts`](../../packages/server/src/http.ts)
applies, before routing, in this order:

- **Host allowlist** on loopback (`127.0.0.1`, `localhost`, `[::1]`
  with the bound port), which defeats DNS rebinding.
- **Origin** must be same-origin or listed in `CO_ALLOWED_ORIGINS`.
- **`Sec-Fetch-Site`**: `cross-site` / `same-site` requests are
  refused, covering no-cors GETs (`<img src>`) that carry no Origin.
- **Token** (constant-time compare) as a Bearer header or an
  `HttpOnly; SameSite=Strict` cookie. The CLI server generates one on
  first start and stores it in `data/local-token`
  ([`config.ts`](../../packages/server/src/config.ts)); the desktop app
  passes a fresh one per launch. Non-loopback binds refuse to start
  without a 16+ character `CO_TOKEN`.
- JSON bodies must be `application/json` (no simple-form CSRF) and
  are size-capped; no GET route has side effects.

## Consequences

- First run needs a sign-in link; `CO_LOOPBACK_AUTH=off` opts out.
- Dev with Vite on another port needs `CO_ALLOWED_ORIGINS`.
- Clients that send no Fetch-Metadata headers (curl, old browsers)
  are only stopped by the token, which is why the token is on by
  default.
