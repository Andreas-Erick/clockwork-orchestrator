import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@co/core";
import { ConfigError, loadConfig } from "../src/config.ts";
import { createLogger } from "../src/log.ts";
import {
  GENAI_SEMCONV,
  createTracer,
  formatTraceparent,
  parseContentCapture,
  parseTelemetryEnv,
  parseTraceparent,
  startToolSpan,
  startWorkflowSpan,
} from "../src/telemetry.ts";
import { refusingServer, startFakeServer } from "../../providers/test/fake-server.ts";
import { bootApp, fakeOllama, ndjson, onCleanup, postJson, readSse, tempDir } from "./harness.ts";

interface OtlpValue {
  stringValue?: string;
  intValue?: string;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values: OtlpValue[] };
}
interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: OtlpValue }[];
  status: { code: number; message?: string };
}
interface OtlpBody {
  resourceSpans: { resource: { attributes: { key: string; value: OtlpValue }[] }; scopeSpans: { scope: { attributes: { key: string; value: OtlpValue }[] }; spans: OtlpSpan[] }[] }[];
}

const CONTENT_KEYS = ["gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.system_instructions"];

/** A real OTLP/HTTP JSON collector on an ephemeral port. */
async function startCollector(status = 200) {
  const bodies: string[] = [];
  const srv = await startFakeServer((req, body, res) => {
    if (req.method === "POST" && req.url === "/v1/traces" && req.headers["content-type"] === "application/json") bodies.push(body);
    res.writeHead(status, { "content-type": "application/json" });
    res.end("{}");
  });
  onCleanup(srv.close);
  const spans = () => bodies.flatMap((b) => (JSON.parse(b) as OtlpBody).resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans)));
  return { url: srv.url, bodies, spans };
}

function attr(span: OtlpSpan | undefined, key: string): string | number | boolean | string[] | undefined {
  const v = span?.attributes.find((a) => a.key === key)?.value;
  if (!v) return undefined;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.boolValue !== undefined) return v.boolValue;
  return v.arrayValue?.values.map((x) => x.stringValue ?? "");
}

const silentLog = () => {
  const lines: { event: string; level: string }[] = [];
  return { lines, log: createLogger({ level: "debug", domain: "test", write: (l) => lines.push(JSON.parse(l) as { event: string; level: string }) }) };
};

/** Fake Ollama: the first call asks for compute_js, the second answers with engine timings. */
function palOllama() {
  let call = 0;
  return fakeOllama({
    chat: (_req, _body, res) => {
      call++;
      res.writeHead(200);
      if (call === 1) {
        res.end(ndjson([{ message: { tool_calls: [{ function: { name: "compute_js", arguments: { code: "return 17 * 23 + 9;" } } }] } }, { done: true, eval_count: 12, prompt_eval_count: 20, prompt_eval_duration: 10_000_000, eval_duration: 30_000_000, load_duration: 250_000_000 }]));
        return;
      }
      res.end(ndjson([{ message: { content: "The exact answer is 400." } }, { done: true, done_reason: "stop", eval_count: 8, prompt_eval_count: 30, prompt_eval_duration: 15_000_000, eval_duration: 40_000_000, load_duration: 0 }]));
    },
  });
}

async function palTurn(app: Awaited<ReturnType<typeof bootApp>>["app"], extra: Record<string, unknown> = {}) {
  const convId = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
  const events = await readSse<ChatStreamEvent>(
    await postJson(app, `/api/conversations/${convId}/messages`, { content: "Calculate 17 * 23 + 9 exactly.", provider: "ollama", model: "m", enablePal: true, ...extra }),
  );
  await app.telemetry.flush();
  return { convId, events };
}

describe("telemetry configuration", () => {
  it("is off by default and accepts loopback collectors, appending /v1/traces", () => {
    expect(parseTelemetryEnv({})).toEqual({ ok: true, config: null });
    for (const host of ["127.0.0.1:4318", "localhost:4318", "[::1]:4318", "127.0.0.2:4318"]) {
      const r = parseTelemetryEnv({ CO_OTLP_ENDPOINT: `http://${host}` });
      expect(r.ok && r.config?.tracesUrl).toBe(`http://${host}/v1/traces`);
    }
    const explicit = parseTelemetryEnv({ CO_OTLP_ENDPOINT: "http://127.0.0.1:4318/v1/traces" });
    expect(explicit.ok && explicit.config?.tracesUrl).toBe("http://127.0.0.1:4318/v1/traces");
    expect(GENAI_SEMCONV).toBe("0.1.0");
  });

  it("refuses a remote collector unless CO_OTLP_ALLOW_REMOTE=1, and rejects bad URLs and embedded credentials", () => {
    expect(parseTelemetryEnv({ CO_OTLP_ENDPOINT: "https://collector.example.com" })).toMatchObject({ ok: false, message: expect.stringMatching(/CO_OTLP_ALLOW_REMOTE=1/) });
    expect(parseTelemetryEnv({ CO_OTLP_ENDPOINT: "http://localhost.evil.example" }).ok).toBe(false);
    expect(parseTelemetryEnv({ CO_OTLP_ENDPOINT: "http://10.0.0.5:4318", CO_OTLP_ALLOW_REMOTE: "true" }).ok).toBe(false);
    const allowed = parseTelemetryEnv({ CO_OTLP_ENDPOINT: "https://collector.example.com/otlp/", CO_OTLP_ALLOW_REMOTE: "1" });
    expect(allowed.ok && allowed.config?.tracesUrl).toBe("https://collector.example.com/otlp/v1/traces");
    expect(parseTelemetryEnv({ CO_OTLP_ENDPOINT: "not a url" }).ok).toBe(false);
    expect(parseTelemetryEnv({ CO_OTLP_ENDPOINT: "http://u:p@127.0.0.1:4318" }).ok).toBe(false);
    expect(parseTelemetryEnv({ CO_OTLP_ENDPOINT: "file:///etc/passwd" }).ok).toBe(false);
    expect(() => loadConfig({ CO_OTLP_ENDPOINT: "https://collector.example.com" }, ".")).toThrow(ConfigError);
    expect(loadConfig({}, ".").telemetry).toBeNull();
  });

  it("parses the content-capture switch case-insensitively, defaulting anything unknown to NO_CONTENT", () => {
    expect(parseContentCapture(undefined)).toBe("NO_CONTENT");
    expect(parseContentCapture("span_only")).toBe("SPAN_ONLY");
    expect(parseContentCapture("SPAN_AND_EVENT")).toBe("SPAN_AND_EVENT");
    expect(parseContentCapture("true")).toBe("NO_CONTENT");
  });
});

describe("OTLP export of a chat turn (fake collector)", () => {
  it("exports a turn span with inference and tool children, required GenAI attributes, and no content by default", async () => {
    const collector = await startCollector();
    const { app } = await bootApp({ ollama: palOllama(), env: { CO_OTLP_ENDPOINT: collector.url } });
    const { convId, events } = await palTurn(app);
    const done = events.find((e) => e.type === "done");
    expect(done?.type === "done" && done.message.status).toBe("complete");

    const spans = collector.spans();
    const root = spans.find((s) => s.name === "invoke_workflow chat_turn");
    const inference = spans.filter((s) => s.name === "chat m");
    const tool = spans.find((s) => s.name === "execute_tool compute_js");
    expect(root).toBeDefined();
    expect(root?.parentSpanId).toBeUndefined();
    expect(inference).toHaveLength(2);
    for (const s of [...inference, tool]) {
      expect(s?.traceId).toBe(root?.traceId);
      expect(s?.parentSpanId).toBe(root?.spanId);
    }
    expect(root?.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(root?.spanId).toMatch(/^[0-9a-f]{16}$/);

    expect(attr(root, "gen_ai.operation.name")).toBe("invoke_workflow");
    expect(attr(root, "gen_ai.conversation.id")).toBe(convId);
    expect(attr(root, "gen_ai.usage.input_tokens")).toBe(50);
    expect(attr(root, "gen_ai.usage.output_tokens")).toBe(20);
    expect(attr(root, "co.pal_calls")).toBe(1);
    expect(root?.kind).toBe(1);

    const [first, second] = inference;
    expect(first?.kind).toBe(3); // CLIENT
    expect(attr(first, "gen_ai.operation.name")).toBe("chat");
    expect(attr(first, "gen_ai.provider.name")).toBe("ollama");
    expect(attr(first, "gen_ai.request.model")).toBe("m");
    expect(attr(first, "gen_ai.request.stream")).toBe(true);
    expect(attr(first, "gen_ai.response.finish_reasons")).toEqual(["tool_calls"]);
    expect(attr(second, "gen_ai.response.finish_reasons")).toEqual(["stop"]);
    expect(attr(second, "gen_ai.usage.input_tokens")).toBe(30);
    expect(attr(second, "co.prefill_ms")).toBe(15);
    expect(attr(second, "co.decode_ms")).toBe(40);
    const ttfc = second?.attributes.find((a) => a.key === "gen_ai.response.time_to_first_chunk")?.value;
    expect(ttfc?.doubleValue).toBeGreaterThanOrEqual(0); // seconds, as a double

    expect(attr(tool, "gen_ai.operation.name")).toBe("execute_tool");
    expect(attr(tool, "gen_ai.tool.name")).toBe("compute_js");
    expect(attr(tool, "gen_ai.tool.type")).toBe("function");
    expect(tool?.status.code).toBe(0);

    // No content anywhere: not as attributes, and not even as stray text in the payload.
    for (const s of spans) for (const k of CONTENT_KEYS) expect(attr(s, k)).toBeUndefined();
    const raw = collector.bodies.join("\n");
    expect(raw).not.toContain("Calculate 17");
    expect(raw).not.toContain("return 17 * 23");
    expect(raw).not.toContain("exact answer");

    // Child spans end inside their parent.
    for (const s of [...inference, tool]) {
      expect(BigInt(s?.startTimeUnixNano ?? 0)).toBeGreaterThanOrEqual(BigInt(root?.startTimeUnixNano ?? 0));
      expect(BigInt(s?.endTimeUnixNano ?? 0)).toBeLessThanOrEqual(BigInt(root?.endTimeUnixNano ?? 0));
    }
    const scope = (JSON.parse(collector.bodies[0] ?? "{}") as OtlpBody).resourceSpans[0]?.scopeSpans[0]?.scope;
    expect(scope?.attributes).toContainEqual({ key: "co.genai_semconv", value: { stringValue: GENAI_SEMCONV } });
  });

  it("records the turn's time breakdown on the receipt (queue, model load, prefill, decode, tools)", async () => {
    const { app } = await bootApp({ ollama: palOllama() });
    const { events } = await palTurn(app);
    const done = events.find((e) => e.type === "done");
    const timings = done?.type === "done" ? done.message.receipt?.timings : undefined;
    expect(timings).toMatchObject({ swapMs: 250, prefillMs: 25, decodeMs: 70, promptTokens: 50 });
    expect(timings?.queueMs).toBeGreaterThanOrEqual(0);
    expect(timings?.toolMs).toBeGreaterThan(0); // the sandboxed child process really ran
    expect(timings).not.toHaveProperty("cachedPromptTokens"); // Ollama does not report prefix-cache hits
  });

  it("captures content only when OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT opts in", async () => {
    const collector = await startCollector();
    const { app } = await bootApp({ ollama: palOllama(), env: { CO_OTLP_ENDPOINT: collector.url, OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: "span_only" } });
    await palTurn(app);
    const spans = collector.spans();
    expect(String(attr(spans.find((s) => s.name === "invoke_workflow chat_turn"), "gen_ai.input.messages"))).toContain("Calculate 17 * 23 + 9");
    expect(String(attr(spans.find((s) => s.name === "execute_tool compute_js"), "gen_ai.tool.call.arguments"))).toContain("return 17 * 23 + 9;");
    expect(String(attr(spans.findLast((s) => s.name === "chat m"), "gen_ai.output.messages"))).toContain("The exact answer is 400.");
  });

  it("never exports content for a sensitive workspace, even with capture on", async () => {
    const collector = await startCollector();
    const { app } = await bootApp({ ollama: palOllama(), env: { CO_OTLP_ENDPOINT: collector.url, OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: "SPAN_AND_EVENT" } });
    const res = await postJson(app, "/api/workspaces", { path: tempDir("co-sensitive-"), sensitive: true });
    expect(res.status).toBe(201);
    const wsId = ((await res.json()) as { workspace: { id: string } }).workspace.id;
    await palTurn(app, { workspaceId: wsId });
    const spans = collector.spans();
    expect(spans.map((s) => s.name)).toEqual(expect.arrayContaining(["invoke_workflow chat_turn", "chat m", "execute_tool compute_js"]));
    expect(attr(spans.find((s) => s.name === "invoke_workflow chat_turn"), "co.sensitive")).toBe(true);
    for (const s of spans) for (const k of CONTENT_KEYS) expect(attr(s, k)).toBeUndefined();
    const raw = collector.bodies.join("\n");
    expect(raw).not.toContain("Calculate 17");
    expect(raw).not.toContain("return 17 * 23");
  });
});

describe("tracer", () => {
  it("strips content attributes set through setAttributes on a span that may not capture content", async () => {
    const collector = await startCollector();
    const tracer = createTracer({ config: { tracesUrl: `${collector.url}/v1/traces`, contentCapture: "SPAN_ONLY" }, log: silentLog().log, serviceVersion: "t" });
    const root = startWorkflowSpan(tracer, { name: "task", sensitive: true });
    const child = startToolSpan(tracer, { name: "fs_read", parent: root });
    expect(child.captureContent).toBe(false); // inherited from the sensitive root
    child.setAttributes({ "gen_ai.tool.call.arguments": "{\"path\":\"secret.txt\"}" });
    child.setContent({ "gen_ai.tool.call.result": "top secret" });
    child.end({ type: "forbidden", message: "denied" });
    root.end();
    await tracer.flush();
    const spans = collector.spans();
    expect(collector.bodies.join("")).not.toContain("secret");
    expect(spans.find((s) => s.name === "execute_tool fs_read")).toMatchObject({ status: { code: 2, message: "denied" } });
    expect(attr(spans.find((s) => s.name === "execute_tool fs_read"), "error.type")).toBe("forbidden");
  });

  it("drops spans with a single warn per outage when the collector is down, without throwing, then recovers", async () => {
    const dead = await refusingServer();
    onCleanup(dead.close);
    const { lines, log } = silentLog();
    const tracer = createTracer({ config: { tracesUrl: `${dead.url}/v1/traces`, contentCapture: "NO_CONTENT" }, log, serviceVersion: "t", maxBatch: 1 });
    for (let i = 0; i < 3; i++) tracer.startSpan(`s${i}`, {}).end();
    await tracer.flush();
    expect(lines.filter((l) => l.event === "otlp_export_failed")).toHaveLength(1);
    expect(lines.find((l) => l.event === "otlp_export_failed")?.level).toBe("WARN");

    const failing = await startCollector(503);
    const tracer503 = createTracer({ config: { tracesUrl: `${failing.url}/v1/traces`, contentCapture: "NO_CONTENT" }, log, serviceVersion: "t" });
    tracer503.startSpan("x", {}).end();
    await expect(tracer503.flush()).resolves.toBeUndefined();
    expect(lines.filter((l) => l.event === "otlp_export_failed")).toHaveLength(2);
  });

  it("is a no-op when disabled and formats/parses W3C traceparent", async () => {
    const off = createTracer({ config: null, log: silentLog().log, serviceVersion: "t" });
    expect(off.enabled).toBe(false);
    const noop = off.startSpan("x", {});
    expect(formatTraceparent(noop)).toBeUndefined();

    const collector = await startCollector();
    const on = createTracer({ config: { tracesUrl: `${collector.url}/v1/traces`, contentCapture: "NO_CONTENT" }, log: silentLog().log, serviceVersion: "t" });
    const span = on.startSpan("x", {});
    const header = formatTraceparent(span);
    expect(header).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(parseTraceparent(header)).toEqual(span.context);
    // A remote parent continues the same trace.
    const remote = parseTraceparent(header);
    expect(remote).not.toBeNull();
    const child = on.startSpan("y", {}, remote ? { parent: remote } : {});
    expect(child.context.traceId).toBe(span.context.traceId);
    expect(parseTraceparent("00-00000000000000000000000000000000-0000000000000001-01")).toBeNull();
    expect(parseTraceparent("garbage")).toBeNull();
    expect(parseTraceparent(undefined)).toBeNull();
  });
});
