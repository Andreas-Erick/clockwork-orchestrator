import { mkdirSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@co/core";
import { bootApp, fakeOllama, getJson, ndjson, postJson, readSse, readUntil, tempDir } from "./harness.ts";

const helloChat = fakeOllama({
  chat: (_req, _body, res) => {
    res.writeHead(200);
    res.end(ndjson([{ message: { content: "Hel" } }, { message: { content: "lo" }, done: true, eval_count: 2 }]));
  },
});

async function newConversation(app: Awaited<ReturnType<typeof bootApp>>["app"]): Promise<string> {
  return ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
}

describe("HTTP API", () => {
  it("creates a conversation, streams a reply, persists it, and titles the conversation", async () => {
    const { app } = await boot();
    const id = await newConversation(app);
    const res = await postJson(app, `/api/conversations/${id}/messages`, { content: "Greet me please", provider: "ollama", model: "m" });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = await readSse<ChatStreamEvent>(res);
    expect(events.map((e) => e.type)).toEqual(["accepted", "queued", "started", "text", "text", "usage", "done"]);
    expect(events.at(-1)).toMatchObject({ type: "done", message: { content: "Hello", status: "complete" } });
    const list = await getJson<{ conversation: { title: string }; messages: unknown[] }>(app, `/api/conversations/${id}/messages`);
    expect(list.conversation.title).toBe("Greet me please");
    expect(list.messages).toHaveLength(2);
  });

  it("warns before loading a model that won't fit in GPU memory", async () => {
    const { app } = await bootApp({
      ollama: fakeOllama({ models: [{ name: "m", size: 30e9 }], chat: (_q, _b, res) => (res.writeHead(200), res.end(ndjson([{ done: true }]))) }),
      host: { gpu: async () => ({ name: "Test GPU", usedMb: 2_000, totalMb: 24_463 }) },
    });
    await getJson(app, "/api/engines?refresh=1");
    const id = await newConversation(app);
    const events = await readSse<ChatStreamEvent>(await postJson(app, `/api/conversations/${id}/messages`, { content: "hi", provider: "ollama", model: "m" }));
    expect(events.find((e) => e.type === "notice")).toMatchObject({ code: "vram_overflow", message: expect.stringMatching(/needs about 34\.9 GB/) });
  });

  it("marks the reply aborted when the client disconnects mid-stream, and stops the engine request", async () => {
    let upstreamClosed = false;
    const { app } = await bootApp({
      ollama: fakeOllama({
        chat: (_req, _b, res) => {
          res.writeHead(200);
          res.write(ndjson([{ message: { content: "partial" } }]));
          res.on("close", () => (upstreamClosed = true));
        },
      }),
    });
    const id = await newConversation(app);
    const ac = new AbortController();
    const res = await postJson(app, `/api/conversations/${id}/messages`, { content: "go", provider: "ollama", model: "m" }, { signal: ac.signal });
    await readUntil(res.body!.getReader(), (t) => t.includes("partial"));
    ac.abort();
    await expect.poll(() => app.store.listMessages(id as never).at(-1)?.status).toBe("aborted");
    expect(app.store.listMessages(id as never).at(-1)?.content).toBe("partial");
    await expect.poll(() => upstreamClosed).toBe(true);
  });

  it("returns readable error envelopes and reports an unreachable engine inside the stream", async () => {
    const { app } = await boot();
    const bad = await fetch(`${app.url}/api/conversations/00000000-0000-4000-8000-000000000000/messages`);
    expect(bad.status).toBe(404);
    expect(await bad.json()).toMatchObject({ code: "not_found", correlationId: expect.any(String) });
    const id = await newConversation(app);
    const events = await readSse<ChatStreamEvent>(await postJson(app, `/api/conversations/${id}/messages`, { content: "x", provider: "lmstudio", model: "m" }));
    expect(events.at(-1)).toMatchObject({ type: "error", code: "engine_unreachable" });
  });

  it("sends a message with the longest attachment the composer allows, in a script that takes several bytes per character", async () => {
    const { app } = await boot();
    const id = await newConversation(app);
    // 750,000 characters of Cyrillic is about 1.3 MB of JSON: over the 1 MB default, inside the message route's limit.
    const content = "Привет мир. ".repeat(62_500).slice(0, 750_000);
    const res = await postJson(app, `/api/conversations/${id}/messages`, { content: "Summarise this", provider: "ollama", model: "m", attachment: { name: "ru.pdf", content } });
    expect(res.status).toBe(200);
    expect((await readSse<ChatStreamEvent>(res)).at(-1)).toMatchObject({ type: "done" });
    // The route still has a ceiling.
    const huge = await postJson(app, `/api/conversations/${id}/messages`, { content: "x", provider: "ollama", model: "m", attachment: { name: "a.txt", content: "\u{1F600}".repeat(1_400_000) } }); // ~5.6 MB
    expect(huge.status).toBe(413);
  });

  it("rejects oversized bodies, foreign origins, rebinding hosts and non-JSON posts", async () => {
    const { app } = await boot();
    const port = new URL(app.url).port;
    expect((await postJson(app, "/api/conversations", { title: "x".repeat(1_100_000) })).status).toBe(413);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { origin: app.url } })).status).toBe(200);
    // No-cors GETs (<img src>, <script src>) carry no Origin; Fetch Metadata still marks them cross-site ([SEC-04]).
    expect((await fetch(`${app.url}/api/conversations`, { headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { "sec-fetch-site": "same-site" } })).status).toBe(403);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { "sec-fetch-site": "none" } })).status).toBe(200);
    expect((await fetch(`${app.url}/api/conversations`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "a=1" })).status).toBe(422);
    const status = await new Promise<number>((resolve) => {
      request({ host: "127.0.0.1", port, path: "/api/health", headers: { host: `evil.example:${port}` } }, (r) => resolve(r.statusCode ?? 0)).end();
    });
    expect(status).toBe(403);
  });

  it("requires the token when one is configured, and accepts the session cookie", async () => {
    const token = "t".repeat(24);
    const { app } = await bootApp({ env: { CO_TOKEN: token } });
    expect((await fetch(`${app.url}/api/conversations`)).status).toBe(401);
    expect((await postJson(app, "/api/session", { token: "wrong" })).status).toBe(401);
    const login = await postJson(app, "/api/session", { token });
    expect(login.status).toBe(204);
    const cookie = login.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/HttpOnly; SameSite=Strict/);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { cookie: cookie.split(";")[0]! } })).status).toBe(200);
    expect((await fetch(`${app.url}/api/conversations`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it("serves the web UI and never a file outside its folder", async () => {
    const base = tempDir("co-web-");
    const web = path.join(base, "web");
    mkdirSync(path.join(web, "assets"), { recursive: true });
    writeFileSync(path.join(web, "index.html"), "<!doctype html><title>ui</title>");
    writeFileSync(path.join(web, "assets", "app.js"), "console.log(1)");
    writeFileSync(path.join(base, "secret.txt"), "TOP-SECRET");
    const { app } = await bootApp({ env: { CO_WEB_DIR: web } });

    const index = await fetch(`${app.url}/some/route`);
    expect(await index.text()).toContain("<title>ui</title>");
    expect(index.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`${app.url}/assets/app.js`)).headers.get("cache-control")).toContain("immutable");
    for (const p of ["/..%2fsecret.txt", "/..%5csecret.txt", "/assets/..%2f..%2fsecret.txt"]) {
      const r = await fetch(`${app.url}${p}`);
      expect(await r.text(), p).not.toContain("TOP-SECRET");
    }
  });

  it("serves the 3D office models un-hashed, typed, and with a CSP that lets GLTFLoader decode them", async () => {
    const web = path.join(tempDir("co-web-"), "web");
    mkdirSync(path.join(web, "office", "models"), { recursive: true });
    writeFileSync(path.join(web, "index.html"), "<!doctype html><title>ui</title>");
    writeFileSync(path.join(web, "office", "models", "agent_desk.glb"), Buffer.from("glTF\u0002\u0000\u0000\u0000"));
    const { app } = await bootApp({ env: { CO_WEB_DIR: web } });

    const glb = await fetch(`${app.url}/office/models/agent_desk.glb`);
    expect(glb.headers.get("content-type")).toBe("model/gltf-binary");
    // Regenerated assets keep their file name, so they must revalidate rather than be cached forever.
    expect(glb.headers.get("cache-control")).toBe("no-cache");
    const csp = (await fetch(`${app.url}/`)).headers.get("content-security-policy") ?? "";
    expect(csp).toMatch(/img-src [^;]*blob:/);
    expect(csp).toMatch(/connect-src [^;]*blob:/);
    expect(csp).toMatch(/script-src 'self'(;|$)/);
  });
});

function boot() {
  return bootApp({ ollama: helloChat });
}
