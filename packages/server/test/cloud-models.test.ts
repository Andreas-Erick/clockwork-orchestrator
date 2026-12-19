import { describe, expect, it } from "vitest";
import { pickEmbeddingModel, pickFastModel, pickMainModel, type ChatStreamEvent, type ProviderStatus } from "@co/core";
import { pickVisionModel } from "../src/ocr.ts";
import { pickJudge } from "../src/writing-bench.ts";
import { workstationLaunchEnv } from "../src/engine-host.ts";
import type { App } from "../src/app.ts";
import { bootApp, createWorkspace, getJson, ndjson, postJson, readSse, tempDir, waitForTaskState, type FakeRoute } from "./harness.ts";
import { makePdf } from "./make-pdf.ts";

/** An Ollama with one local model and a tiny stub of a cloud model that also reports vision. */
function ollamaWithCloud(sent: string[]): FakeRoute {
  const models = [
    { name: "m", size: 1e9 },
    { name: "seer:latest", size: 400, remote_model: "seer:300b", remote_host: "https://ollama.com:443" },
    { name: "embed-embed:cloud", size: 300 },
  ];
  return (req, body, res) => {
    if (req.url === "/api/version") return void res.end(JSON.stringify({ version: "test" }));
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models }));
    if (req.url === "/api/ps") return void res.end(JSON.stringify({ models: [] }));
    if (req.url === "/api/show") return void res.end(JSON.stringify({ capabilities: ["completion", "tools", ...(body.includes("seer") ? ["vision"] : [])] }));
    sent.push(`${req.url} ${body}`);
    if (req.url === "/api/chat") return void res.end(ndjson([{ message: { content: "Hello." } }, { done: true }]));
    res.writeHead(404).end("{}");
  };
}

async function boot() {
  const sent: string[] = [];
  const { app, dataDir } = await bootApp({ ollama: ollamaWithCloud(sent) });
  await expect.poll(() => app.engines.lastScan().some((e) => e.models.length === 3)).toBe(true);
  return { app, dataDir, sent };
}
const conversation = async (app: App) => ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
const say = async (app: App, id: string, body: Record<string, unknown>) => {
  const res = await postJson(app, `/api/conversations/${id}/messages`, { provider: "ollama", model: "seer:latest", content: "Hi", effort: "instant", ...body });
  return res.headers.get("content-type")?.includes("event-stream") ? JSON.stringify(await readSse<ChatStreamEvent>(res)) : await res.text();
};

describe("cloud models are never an automatic choice", () => {
  it("leaves them out of every pick, even when they are the smallest or the only one", () => {
    const cloud = { provider: "ollama", model: "seer:latest", sizeBytes: 400, remote: true };
    const local = { provider: "ollama", model: "qwen3:8b", sizeBytes: 5e9 };
    expect(pickFastModel([cloud, local])).toBe(local);
    expect(pickMainModel([cloud, local], null)).toBe(local);
    expect(pickMainModel([cloud], 24_000)).toBeNull();
    expect(pickFastModel([{ ...cloud, remote: undefined, model: "gemma4:cloud" }])).toBeNull();
    expect(pickEmbeddingModel([{ provider: "ollama", model: "qwen3-embedding:cloud", sizeBytes: 300 }])).toBeNull();
    const scan = [{ id: "ollama", reachable: true, models: [{ id: "seer:latest", sizeBytes: 400, capabilities: ["vision"], remote: true }] }] as unknown as ProviderStatus[];
    expect(pickVisionModel(scan)).toBeNull();
    expect(pickJudge(scan, { provider: "ollama", model: "m" })).toEqual({ judge: { provider: "ollama", model: "m" }, selfJudged: true });
  });

  it("starts Ollama without cloud features unless the user's own setting says otherwise", () => {
    expect(workstationLaunchEnv("ollama", {})["OLLAMA_NO_CLOUD"]).toBe("1");
    expect(workstationLaunchEnv("ollama", { OLLAMA_NO_CLOUD: "0" })["OLLAMA_NO_CLOUD"]).toBe("0");
  });
});

describe("what a cloud model may be sent", () => {
  it("never gets a scanned page", async () => {
    const { app, sent } = await boot();
    const res = await fetch(`${app.url}/api/documents/extract`, { method: "POST", headers: { "content-type": "application/pdf" }, body: new Uint8Array(makePdf([null])) });
    expect(((await res.json()) as { ocrModel: string | null }).ocrModel).toBeNull();
    expect(sent).toEqual([]);
  });

  it("answers plain chat when the user picked it", async () => {
    const { app, sent } = await boot();
    expect(await say(app, await conversation(app), {})).toContain("Hello.");
    expect(sent).toHaveLength(1);
  });

  it("is refused a document, a folder, and a conversation that used one before, with nothing sent or stored", async () => {
    const { app, sent } = await boot();
    const id = await conversation(app);
    expect(await say(app, id, { attachment: { name: "a.txt", content: "SECRET" } })).toContain("Ollama's servers");
    const ws = await createWorkspace(app, tempDir("co-cloud-"));
    expect(await say(app, id, { workspaceId: ws })).toContain("Ollama's servers");
    expect((await getJson<{ messages: unknown[]; document: unknown }>(app, `/api/conversations/${id}/messages`))).toMatchObject({ messages: [], document: null });

    await say(app, id, { model: "m", attachment: { name: "a.txt", content: "SECRET" } });
    await fetch(`${app.url}/api/conversations/${id}/document`, { method: "DELETE" });
    const before = sent.length;
    expect(await say(app, id, { content: "And now?" })).toContain("Ollama's servers");
    expect(sent).toHaveLength(before);
  });

  it("can't run a task", async () => {
    const { app, sent } = await boot();
    const ws = await createWorkspace(app, tempDir("co-cloud-"));
    const res = await postJson(app, "/api/tasks", { goal: "Read my files", workspaceId: ws, provider: "ollama", model: "seer:latest" });
    if (res.status === 201) {
      const { task } = (await res.json()) as { task: { id: string } };
      expect((await waitForTaskState(app, task.id, "failed")).task.error).toContain("Ollama's servers");
    }
    expect(sent).toEqual([]);
  });
});
