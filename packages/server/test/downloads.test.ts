import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import type { Download } from "@co/core";
import type { App } from "../src/app.ts";
import { bootApp, fakeOllama, firstSseFrame, getJson, postJson } from "./harness.ts";

const line = (o: unknown) => JSON.stringify(o) + "\n";

async function boot(onPull: (model: string, res: ServerResponse) => void, host = {}): Promise<{ app: App; models: { name: string; size: number }[] }> {
  const models = [{ name: "existing:1b", size: 1e9 }];
  const { app } = await bootApp({ ollama: fakeOllama({ models, pull: (_req, body, res) => onPull((JSON.parse(body) as { model: string }).model, res) }), host });
  return { app, models };
}

const start = (app: App, body: unknown) => postJson(app, "/api/downloads", body);
const latest = async (app: App) => (await firstSseFrame<Download[]>(app, "/api/downloads/stream"))[0];

describe("model downloads", () => {
  it("streams layer progress, finishes, and the new model appears in the engine list", async () => {
    const { app, models } = await boot((model, res) => {
      res.writeHead(200);
      res.write(line({ status: "pulling manifest" }));
      res.write(line({ status: "pulling aaa", digest: "sha256:aaa", total: 4000, completed: 1000 }));
      res.write(line({ status: "pulling bbb", digest: "sha256:bbb", total: 1000, completed: 1000 }));
      res.write(line({ status: "pulling aaa", digest: "sha256:aaa", total: 4000, completed: 4000 }));
      res.write(line({ status: "verifying sha256 digest" }));
      models.push({ name: model, size: 5000 });
      res.end(line({ status: "success" }));
    });
    expect((await start(app, { provider: "ollama", model: "qwen3:14b" })).status).toBe(202);
    await expect.poll(async () => (await latest(app))?.status).toBe("done");
    expect(await latest(app)).toMatchObject({ model: "qwen3:14b", completedBytes: 5000, totalBytes: 5000, error: null, warnings: [] });
    const engines = await getJson<{ engines: { id: string; models: { id: string }[] }[] }>(app, "/api/engines");
    expect(engines.engines.find((e) => e.id === "ollama")?.models.map((m) => m.id)).toContain("qwen3:14b");
  });

  it("warns when the model is bigger than the GPU's memory", async () => {
    const { app } = await boot(
      (_m, res) => {
        res.writeHead(200);
        res.write(line({ status: "pulling aaa", digest: "sha256:aaa", total: 30e9, completed: 0 }));
      },
      { gpu: async () => ({ name: "Test GPU", usedMb: 0, totalMb: 24_463 }) },
    );
    await start(app, { provider: "ollama", model: "huge:70b" });
    await expect.poll(async () => (await latest(app))?.warnings.join(" ")).toMatch(/too big for your 24 GB of GPU memory/);
  });

  it("reports an unknown model name in plain words", async () => {
    const { app } = await boot((_m, res) => {
      res.writeHead(200);
      res.end(line({ error: "pull model manifest: file does not exist" }));
    });
    await start(app, { provider: "ollama", model: "nope:1b" });
    await expect.poll(async () => (await latest(app))?.status).toBe("failed");
    expect((await latest(app))?.error).toMatch(/no model called "nope:1b"/);
  });

  it("cancels a running download and stops the upstream request", async () => {
    let upstreamClosed = false;
    const { app } = await boot((_m, res) => {
      res.writeHead(200);
      res.write(line({ status: "pulling aaa", digest: "sha256:aaa", total: 9e9, completed: 1e6 }));
      res.on("close", () => (upstreamClosed = true));
    });
    const { download } = (await (await start(app, { provider: "ollama", model: "big:70b" })).json()) as { download: Download };
    await expect.poll(async () => (await latest(app))?.status).toBe("downloading");
    expect((await postJson(app, `/api/downloads/${download.id}/cancel`)).status).toBe(204);
    await expect.poll(async () => (await latest(app))?.status).toBe("cancelled");
    await expect.poll(() => upstreamClosed).toBe(true);
    expect((await postJson(app, `/api/downloads/${download.id}/cancel`)).status).toBe(409);
  });

  it("starts the same model only once", async () => {
    const { app } = await boot((_m, res) => {
      res.writeHead(200);
      res.write(line({ status: "pulling manifest" }));
    });
    const a = ((await (await start(app, { provider: "ollama", model: "m:1b" })).json()) as { download: Download }).download;
    const b = ((await (await start(app, { provider: "ollama", model: "m:1b" })).json()) as { download: Download }).download;
    expect(b.id).toBe(a.id);
  });

  it.each([
    [{ provider: "ollama", model: "" }],
    [{ provider: "ollama", model: "../../etc/passwd" }],
    [{ provider: "ollama", model: "a b" }],
    [{ provider: "ollama", model: "x; rm -rf /" }],
    [{ provider: "lmstudio", model: "qwen3:8b" }],
  ])("rejects %j with 422", async (body) => {
    const { app } = await boot((_m, res) => res.end());
    expect((await start(app, body)).status).toBe(422);
  });
});
