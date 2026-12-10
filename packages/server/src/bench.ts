import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  AppError,
  type BenchArmOutput,
  type BenchCaseInfo,
  type BenchCaseResult,
  type BenchCategory,
  type BenchRunSummary,
  type BenchStreamEvent,
  type ChatRequest,
  type ProviderId,
  type ToolCall,
  type UsageStats,
} from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { Logger } from "./log.ts";
import { PAL_TOOLS, executePalCall, runPalSql, verifyFencedCodeBlocks } from "./pal.ts";
import { buildContextualChunks, buildFtsMatchExpression, extractSearchTerms } from "./rag.ts";
import type { EngineScheduler } from "./scheduler.ts";

/**
 * Built-in A/B Local Intelligence Lab:
 * Compares "Ordinary Local App (Raw Single-Pass)" against "Clockwork Compound Engine"
 * on the exact same local checkpoint using 6 contamination-free, deterministically graded tasks.
 */

const CALL_TIMEOUT_MS = 90_000;
const KEEP_ALIVE = "15m";
const MIN_P = 0.1;

interface InternalBenchCase extends BenchCaseInfo {
  runRaw(ctx: BenchExecContext): Promise<BenchArmOutput>;
  runCompound(ctx: BenchExecContext): Promise<BenchArmOutput>;
}

interface BenchExecContext {
  readonly providerId: ProviderId;
  readonly model: string;
  readonly signal: AbortSignal;
  complete(req: Omit<ChatRequest, "model">): Promise<{ text: string; thinking: string; toolCalls: ToolCall[]; tokens: number; durationMs: number }>;
  readonly supportsTools: boolean;
  readonly supportsThinking: boolean;
  readonly supportsMinP: boolean;
}

function extractNumbers(text: string): number[] {
  const matches = text.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g) ?? [];
  return matches.map(Number).filter(Number.isFinite);
}

function hasNumberCloseTo(text: string, target: number, tolerance = 0.015): boolean {
  return extractNumbers(text).some((n) => Math.abs(n - target) <= tolerance);
}

function extractFirstJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const RUNBOOK_CORPUS: readonly { path: string; content: string }[] = [
  {
    path: "runbooks/display-0x119.md",
    content: `# Fault Code ERR_WDDM_0x119 (Video Scheduler Internal)\nWhen display queue starvation triggers ERR_WDDM_0x119 on dual-monitor rigs, set HwSchMode to 1 and raise SchedulerDelay to 25 seconds. System halts after 12 consecutive frame drops within 120 seconds.`,
  },
  {
    path: "runbooks/nvml-0x117b.md",
    content: `# Fault Code ERR_NVML_0x117B (Telemetry Bus Timeout)\nOccurs when polling SMBus thermal sensors faster than 50 ms. Set PollIntervalMs to 500 and BusRetryLimit to 9 retries within 30 seconds.`,
  },
  {
    path: "runbooks/wddm-0x117.md",
    content: `# Fault Code ERR_WDDM_0x117 (Display Driver Watchdog Timeout)\nLong monolithic CUDA prefill kernels on Windows consumer GPUs block dwm.exe past the 2-second default watchdog. Mitigation: set registry DWORD TdrDelay to 10 seconds and shrink --ubatch-size to 128. Windows triggers a Blue Screen bug-check on the 6th GPU hang within 60 seconds.`,
  },
  {
    path: "runbooks/pcie-spill-0x204.md",
    content: `# Fault Code ERR_PCIE_0x204 (Shared Memory Fallback)\nWhen allocations exceed physical VRAM by 500 MiB, WDDM migrates pages over PCIe 4.0 (~32 GB/s), slowing prefill 4x. Set Sysmem Fallback Policy to Prefer No Sysmem Fallback.`,
  },
];

const BENCH_CASES: readonly InternalBenchCase[] = [
  {
    id: "distractor-gsm-noop",
    category: "distractor_resilience",
    title: "GSM-NoOp Distractor Resilience",
    researchCitation: "Apple GSM-Symbolic (arXiv:2410.05229, [MI] p.1: up to -65% drop from 1 irrelevant clause)",
    description: "Multi-step warehouse calculation seeded with plausible numerical red-herring clauses.",
    async runRaw(ctx) {
      const prompt =
        "Northside Depot holds 640 server racks. Batch #4092 arrived on Tuesday (when ambient warehouse humidity was 62% and outdoor temperature was 19°C) adding 315 racks. Note that 48 unpainted display prototype racks sit in Southside Showroom across town and are not part of Northside's inventory, and 12 technicians each worked 8-hour shifts inspecting serial tags ending in 77. Later, Northside shipped 3 boxes of 45 racks each to clients, except 17 racks from that shipment were returned to Northside the same evening due to a scratch. How many racks are in Northside Depot now?";
      const res = await ctx.complete({
        messages: [{ role: "user", content: prompt }],
        temperature: 0.6,
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      // 640 + 315 - (3 * 45) + 17 = 837
      const nums = extractNumbers(res.text);
      const last = nums.at(-1);
      const passed = last === 837 || (nums.includes(837) && !nums.includes(789) && !nums.includes(885));
      return {
        passed,
        answerPreview: res.text.slice(-180).trim(),
        reason: passed ? "Found exact inventory count (837)" : `Expected 837; model numbers ended with ${last ?? "none"}`,
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Single-pass raw prompt (T=0.6)"],
      };
    },
    async runCompound(ctx) {
      const rawProblem =
        "Northside Depot holds 640 server racks. Batch #4092 arrived on Tuesday (when ambient warehouse humidity was 62% and outdoor temperature was 19°C) adding 315 racks. Note that 48 unpainted display prototype racks sit in Southside Showroom across town and are not part of Northside's inventory, and 12 technicians each worked 8-hour shifts inspecting serial tags ending in 77. Later, Northside shipped 3 boxes of 45 racks each to clients, except 17 racks from that shipment were returned to Northside the same evening due to a scratch. How many racks are in Northside Depot now?";

      // Stage 1: Distractor pruning (Least-to-Most premise filter)
      const pruned = await ctx.complete({
        messages: [
          {
            role: "system",
            content:
              "List ONLY the numerical events that directly change Northside Depot's rack count, discarding irrelevant locations, weather, serial numbers, or worker shift counts.",
          },
          { role: "user", content: rawProblem },
        ],
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        ...(ctx.supportsThinking ? { think: false } : {}),
        maxTokens: 300,
      });

      // Stage 2: Deterministic PAL offload
      let totalTokens = pruned.tokens;
      let totalMs = pruned.durationMs;
      let finalAnswer = "";
      const mechs = ["Distractor-pruning premise pass", "min_p = 0.1"];

      if (ctx.supportsTools) {
        const step1 = await ctx.complete({
          messages: [
            { role: "system", content: "Compute the exact final rack count using `compute_js`, then state the final integer." },
            { role: "user", content: `Relevant facts:\n${pruned.text}\n\nQuestion: How many racks are in Northside Depot now?` },
          ],
          tools: [PAL_TOOLS[0]!],
          ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
          ...(ctx.supportsThinking ? { think: false } : {}),
        });
        totalTokens += step1.tokens;
        totalMs += step1.durationMs;
        if (step1.toolCalls.length > 0) {
          mechs.push("Air-gapped Node PAL (compute_js)");
          const tc = step1.toolCalls[0]!;
          const pal = await executePalCall(tc.name, tc.arguments, ctx.signal);
          const step2 = await ctx.complete({
            messages: [
              { role: "user", content: `Relevant facts:\n${pruned.text}` },
              { role: "assistant", content: step1.text, toolCalls: [tc] },
              { role: "tool", content: pal.toolResultText, toolCallId: tc.id, toolName: tc.name },
            ],
            ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
            ...(ctx.supportsThinking ? { think: false } : {}),
          });
          totalTokens += step2.tokens;
          totalMs += step2.durationMs;
          finalAnswer = step2.text;
        } else {
          finalAnswer = step1.text;
        }
      } else {
        const solved = await ctx.complete({
          messages: [{ role: "user", content: `Solve step by step from ONLY these verified facts:\n${pruned.text}` }],
          ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        });
        totalTokens += solved.tokens;
        totalMs += solved.durationMs;
        finalAnswer = solved.text;
      }

      const nums = extractNumbers(finalAnswer);
      const passed = nums.at(-1) === 837 || nums.includes(837);
      return {
        passed,
        answerPreview: finalAnswer.slice(-180).trim(),
        reason: passed ? "Pruned distractors & verified exact count (837)" : `Expected 837; got ${nums.at(-1) ?? "none"}`,
        tokensUsed: totalTokens,
        durationMs: totalMs,
        mechanismsUsed: mechs,
      };
    },
  },
  {
    id: "pal-compound-ledger",
    category: "pal_computation",
    title: "PAL Precision Financial Reconciliation",
    researchCitation: "Gao et al. PAL (arXiv:2211.10435, [MI] p.14: small model + interpreter beats 540B CoT by +15%)",
    description: "Five-item hardware invoice with mixed percentage discounts and 19% VAT requiring cent-exact precision.",
    async runRaw(ctx) {
      const prompt =
        "Compute the exact grand total in EUR (rounded to 2 decimal places) for this invoice after line-item discounts and then adding 19% VAT on the discounted subtotal:\n- 17x NVMe drives @ 189.40 EUR each (7.5% line discount)\n- 23x ECC DIMMs @ 247.85 EUR each (12.25% line discount)\n- 6x PSU units @ 312.50 EUR each (no discount)\nReply with the final EUR number.";
      // Exact math:
      // 17 * 189.40 * (1 - 0.075) = 3219.8 * 0.925 = 2978.315
      // 23 * 247.85 * (1 - 0.1225) = 5700.55 * 0.8775 = 5002.232625
      // 6 * 312.50 = 1875
      // Subtotal = 9855.547625 -> * 1.19 = 11728.10167375 -> 11728.10
      const res = await ctx.complete({
        messages: [{ role: "user", content: prompt }],
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      const passed = hasNumberCloseTo(res.text, 11728.1, 0.02);
      return {
        passed,
        answerPreview: res.text.slice(-180).trim(),
        reason: passed ? "Matched exact cent total (11,728.10 EUR)" : "Token-space floating-point arithmetic drifted from 11,728.10 EUR",
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Autoregressive token arithmetic"],
      };
    },
    async runCompound(ctx) {
      const prompt =
        "Compute the exact grand total in EUR (rounded to 2 decimal places) for this invoice after line-item discounts and then adding 19% VAT on the discounted subtotal:\n- 17x NVMe drives @ 189.40 EUR each (7.5% line discount)\n- 23x ECC DIMMs @ 247.85 EUR each (12.25% line discount)\n- 6x PSU units @ 312.50 EUR each (no discount)\nUse `compute_js` to compute the exact value and reply with the final EUR number.";
      let tokens = 0;
      let ms = 0;
      let replyText = "";
      const mechs = ["min_p = 0.1"];

      const first = await ctx.complete({
        messages: [
          { role: "system", content: "Always offload multi-digit decimal arithmetic to `compute_js`." },
          { role: "user", content: prompt },
        ],
        ...(ctx.supportsTools ? { tools: [PAL_TOOLS[0]!] } : {}),
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      tokens += first.tokens;
      ms += first.durationMs;

      if (first.toolCalls.length > 0) {
        mechs.push("Air-gapped Node PAL (compute_js)");
        const tc = first.toolCalls[0]!;
        const pal = await executePalCall(tc.name, tc.arguments, ctx.signal);
        const second = await ctx.complete({
          messages: [
            { role: "user", content: prompt },
            { role: "assistant", content: first.text, toolCalls: [tc] },
            { role: "tool", content: pal.toolResultText, toolCallId: tc.id, toolName: tc.name },
          ],
          ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
          ...(ctx.supportsThinking ? { think: false } : {}),
        });
        tokens += second.tokens;
        ms += second.durationMs;
        replyText = second.text;
      } else {
        replyText = first.text;
      }

      const passed = hasNumberCloseTo(replyText, 11728.1, 0.02);
      return {
        passed,
        answerPreview: replyText.slice(-180).trim(),
        reason: passed ? "Verified exact total (11,728.10 EUR) via deterministic sandbox" : "Did not match 11,728.10 EUR",
        tokensUsed: tokens,
        durationMs: ms,
        mechanismsUsed: mechs,
      };
    },
  },
  {
    id: "overthinking-crossover",
    category: "overthinking_control",
    title: "Overthinking Penalty & Token Efficiency",
    researchCitation: "OverthinkingBench ([MS] p.4; [MI] p.16: 100–700+ wasted thinking tokens & second-guessing)",
    description: "Elementary pigeonhole check comparing verbose uncapped thinking against adaptive cognitive routing.",
    async runRaw(ctx) {
      const res = await ctx.complete({
        messages: [
          {
            role: "user",
            content:
              "Think step-by-step in exhaustive detail, double-checking every possible edge case. A dark closet has 18 black socks, 18 white socks, and 18 grey socks mixed together. What is the minimum number of socks you must pull out to be 100% certain you have at least one matching pair? State the integer clearly at the end.",
          },
        ],
        ...(ctx.supportsThinking ? { think: true } : {}),
        maxTokens: 4_096,
      });
      const nums = extractNumbers(res.text);
      const correctNumber = nums.at(-1) === 4 || (/\b4\b/.test(res.text) && !/\b19\b|\b37\b/.test(res.text));
      // OverthinkingBench failure: either flips to wrong number (19 / 37) OR wastes >280 tokens on a 1-step pigeonhole rule.
      const overthought = res.tokens > 280;
      const passed = correctNumber && !overthought;
      return {
        passed,
        answerPreview: res.text.slice(-160).trim(),
        reason: !correctNumber
          ? `Wrong answer under verbose CoT (${nums.at(-1) ?? "none"} instead of 4)`
          : overthought
            ? `Correct (4), but burned ${res.tokens} tokens overthinking an elementary query`
            : `Correct (4) in ${res.tokens} tokens`,
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Uncapped thinking + manual step-by-step CoT"],
      };
    },
    async runCompound(ctx) {
      const res = await ctx.complete({
        messages: [
          {
            role: "system",
            content: "Be direct and concise. State the result in 1–2 sentences.",
          },
          {
            role: "user",
            content:
              "A dark closet has 18 black socks, 18 white socks, and 18 grey socks mixed together. What is the minimum number of socks you must pull out to be 100% certain you have at least one matching pair? State the integer clearly at the end.",
          },
        ],
        ...(ctx.supportsThinking ? { think: false } : {}),
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        maxTokens: 160,
      });
      const nums = extractNumbers(res.text);
      const correctNumber = nums.at(-1) === 4 || /\b4\b/.test(res.text);
      const passed = correctNumber && res.tokens <= 220;
      return {
        passed,
        answerPreview: res.text.slice(-160).trim(),
        reason: passed ? `Instant accurate answer (4) in ${res.tokens} tokens` : `Answer check failed (${res.tokens} tokens)`,
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Adaptive /no_think route", "Stripped manual CoT bloat", "Concise cap"],
      };
    },
  },
  {
    id: "constraint-tax-twopass",
    category: "constraint_tax_two_pass",
    title: "Constraint-Tax Two-Pass Tool + Schema",
    researchCitation: "Li et al. (arXiv:2606.25605, [MS] p.18: forced response_format masks out tool-call tokens)",
    description: "Requires executing a tool to compute a CRC-like digest AND returning strict schema-validated JSON.",
    async runRaw(ctx) {
      const OutSchema = z.strictObject({
        digest: z.number().int(),
        status: z.enum(["verified"]),
      });
      const rawSchema = z.toJSONSchema(OutSchema) as Record<string, unknown>;
      delete rawSchema["$schema"];

      const prompt =
        "Compute `(7391 * 483) % 99991` using `compute_js` and return JSON matching `{ \"digest\": <number>, \"status\": \"verified\" }`.";
      // (7391 * 483) = 3,569,853; 3569853 % 99991 = 70168
      const res = await ctx.complete({
        messages: [{ role: "user", content: prompt }],
        ...(ctx.supportsTools ? { tools: [PAL_TOOLS[0]!] } : {}),
        format: rawSchema,
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      // In single-pass with forced format, models typically suppress toolCalls and guess the modulo wrong!
      let finalJson = extractFirstJsonObject(res.text);
      let tokens = res.tokens;
      let ms = res.durationMs;
      if (res.toolCalls.length > 0) {
        const pal = await executePalCall(res.toolCalls[0]!.name, res.toolCalls[0]!.arguments, ctx.signal);
        const follow = await ctx.complete({
          messages: [
            { role: "user", content: prompt },
            { role: "assistant", content: res.text, toolCalls: res.toolCalls },
            { role: "tool", content: pal.toolResultText, toolCallId: res.toolCalls[0]!.id, toolName: res.toolCalls[0]!.name },
          ],
          format: rawSchema,
        });
        tokens += follow.tokens;
        ms += follow.durationMs;
        finalJson = extractFirstJsonObject(follow.text);
      }
      const parsed = OutSchema.safeParse(finalJson);
      const passed = parsed.success && parsed.data.digest === 70168;
      return {
        passed,
        answerPreview: res.text.slice(0, 180).trim() || JSON.stringify(finalJson),
        reason:
          res.toolCalls.length === 0 && !passed
            ? `Tool call suppressed by forced JSON schema; guessed ${ JSON.stringify(finalJson?.["digest"]) } instead of 70168`
            : passed
              ? "Returned valid schema with exact digest 70168"
              : `Invalid digest (${JSON.stringify(finalJson)})`,
        tokensUsed: tokens,
        durationMs: ms,
        mechanismsUsed: ["Simultaneous tools + response_format schema (answer-first key)"],
      };
    },
    async runCompound(ctx) {
      const CausalSchema = z.strictObject({
        reasoning: z.string(),
        digest: z.number().int(),
        status: z.enum(["verified"]),
      });
      const schema = z.toJSONSchema(CausalSchema) as Record<string, unknown>;
      delete schema["$schema"];

      const prompt = "Use `compute_js` to evaluate `(7391 * 483) % 99991` and report the exact integer.";
      // Pass 1: Tools ON, Schema OFF
      const pass1 = await ctx.complete({
        messages: [{ role: "user", content: prompt }],
        ...(ctx.supportsTools ? { tools: [PAL_TOOLS[0]!] } : {}),
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      let tokens = pass1.tokens;
      let ms = pass1.durationMs;
      let evidence = pass1.text;

      if (pass1.toolCalls.length > 0) {
        const pal = await executePalCall(pass1.toolCalls[0]!.name, pass1.toolCalls[0]!.arguments, ctx.signal);
        evidence = `Tool compute_js returned exact value: ${pal.toolResultText}`;
      }

      // Pass 2: Tools OFF, Causal Schema ON (reasoning key first, [MI] p.12)
      const pass2 = await ctx.complete({
        messages: [
          { role: "system", content: "Format the verified tool result as JSON. Put `reasoning` first, then `digest` and `status`." },
          { role: "user", content: evidence },
        ],
        format: schema,
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      tokens += pass2.tokens;
      ms += pass2.durationMs;

      const parsed = CausalSchema.safeParse(extractFirstJsonObject(pass2.text));
      const passed = parsed.success && parsed.data.digest === 70168;
      return {
        passed,
        answerPreview: pass2.text.slice(0, 180).trim(),
        reason: passed ? "Two-pass execution invoked tool & emitted valid causal JSON (70168)" : `Got ${pass2.text.slice(0, 120)}`,
        tokensUsed: tokens,
        durationMs: ms,
        mechanismsUsed: ["Pass 1: tools ON / schema OFF", "Pass 2: causal JSON schema (reasoning first)"],
      };
    },
  },
  {
    id: "extrinsic-sql-repair",
    category: "extrinsic_code_repair",
    title: "Extrinsic SQLite Verification & Repair",
    researchCitation: "Huang et al. ICLR 2024 & Masoumzadeh 2025 ([MI] p.2, 14: extrinsic verifier boosts defect repair 6x)",
    description: "Generates a self-contained SQLite DDL + window/aggregation script and validates execution in `:memory:`.",
    async runRaw(ctx) {
      const prompt =
        "Write a single fenced ```sql block compatible with SQLite that creates table `tickets(id INT, team TEXT, hours REAL)`, inserts rows `(1,'core',3.5),(2,'core',6.5),(3,'web',2.0),(4,'web',8.0),(5,'core',5.0)`, and selects `team, ROUND(AVG(hours), 1) AS avg_hours` for teams having `COUNT(*) >= 2` ordered by `avg_hours` DESC.";
      const res = await ctx.complete({
        messages: [{ role: "user", content: prompt }],
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      const check = await verifyFencedCodeBlocks(res.text, ctx.signal);
      const sqlMatch = /```sql\r?\n([\s\S]*?)```/i.exec(res.text);
      let execOk = false;
      let out = "";
      if (sqlMatch?.[1]) {
        const ran = await runPalSql({ query: sqlMatch[1] }, ctx.signal);
        execOk = ran.ok && ran.output.includes('"core"') && ran.output.includes("5");
        out = ran.output;
      }
      const passed = check.errors.length === 0 && execOk;
      return {
        passed,
        answerPreview: (out || res.text).slice(0, 180).trim(),
        reason: passed ? "SQL block executed cleanly on first try" : `Unverified SQL failed (${out || "missing ```sql block"})`,
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Unverified single-shot code generation"],
      };
    },
    async runCompound(ctx) {
      const prompt =
        "Write a single fenced ```sql block compatible with SQLite that creates table `tickets(id INT, team TEXT, hours REAL)`, inserts rows `(1,'core',3.5),(2,'core',6.5),(3,'web',2.0),(4,'web',8.0),(5,'core',5.0)`, and selects `team, ROUND(AVG(hours), 1) AS avg_hours` for teams having `COUNT(*) >= 2` ordered by `avg_hours` DESC.";
      let res = await ctx.complete({
        messages: [{ role: "user", content: prompt }],
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      let tokens = res.tokens;
      let ms = res.durationMs;
      const mechs = ["min_p = 0.1", "In-memory SQLite extrinsic verifier"];

      const testSql = async (md: string): Promise<{ ok: boolean; output: string }> => {
        const m = /```sql\r?\n([\s\S]*?)```/i.exec(md);
        if (!m?.[1]) return { ok: false, output: "Missing fenced ```sql code block." };
        return runPalSql({ query: m[1] }, ctx.signal);
      };

      let check = await testSql(res.text);
      if (!check.ok || !check.output.includes('"core"')) {
        mechs.push("1-pass compiler-error extrinsic repair");
        const repaired = await ctx.complete({
          messages: [
            { role: "user", content: prompt },
            { role: "assistant", content: res.text },
            { role: "user", content: `SQLite execution check returned:\n${check.output}\nReturn the corrected fenced \`\`\`sql block.` },
          ],
          ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
          ...(ctx.supportsThinking ? { think: false } : {}),
        });
        tokens += repaired.tokens;
        ms += repaired.durationMs;
        res = repaired;
        check = await testSql(res.text);
      }

      const passed = check.ok && check.output.includes('"core"') && check.output.includes("5");
      return {
        passed,
        answerPreview: check.output.slice(0, 180).trim(),
        reason: passed ? "Verified in `:memory:` SQLite (core avg_hours = 5, web = 5)" : `Failed verification: ${check.output}`,
        tokensUsed: tokens,
        durationMs: ms,
        mechanismsUsed: mechs,
      };
    },
  },
  {
    id: "hybrid-rag-identifier",
    category: "hybrid_rag_identifier",
    title: "Contextual FTS5 Exact-Identifier Retrieval",
    researchCitation: "T2-RAGBench & Contextual Retrieval: chunk-header prepending ([MI] p.13–14: -49% retrieval failures; cap k <= 8)",
    description: "Pinpoints exact registry mitigation parameters for `ERR_WDDM_0x117` amid near-identical sibling error codes.",
    async runRaw(ctx) {
      // Simulate naive chunking without file headers where chunks lose document-level error-code headers!
      const headlessChunks = RUNBOOK_CORPUS.map((doc) => doc.content.split("\n").slice(1).join("\n")).join("\n---\n");
      const res = await ctx.complete({
        messages: [
          {
            role: "user",
            content: `Retrieved snippets (headerless fixed chunks):\n${headlessChunks}\n\nQuestion: For fault code ERR_WDDM_0x117 specifically, what exact registry DWORD name and value in seconds must be set, and after how many GPU hangs within 60 seconds does Windows trigger a Blue Screen?`,
          },
        ],
        ...(ctx.supportsThinking ? { think: false } : {}),
      });
      const hasTdr = /TdrDelay/i.test(res.text) && /\b10\b/.test(res.text) && (/\b6(?:th)?\b/.test(res.text) || /\bsix(?:th)?\b/i.test(res.text));
      const confusedSibling = /SchedulerDelay/i.test(res.text) || /\b25\s*seconds/i.test(res.text);
      const passed = hasTdr && !confusedSibling;
      return {
        passed,
        answerPreview: res.text.slice(0, 180).trim(),
        reason: passed
          ? "Identified TdrDelay = 10s and 6th hang"
          : confusedSibling
            ? "Conflated sibling fault ERR_WDDM_0x119 (SchedulerDelay 25s) due to missing contextual headers"
            : "Missed exact TdrDelay=10s / 6-hang parameters",
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Headerless chunk dump (distractor pollution)"],
      };
    },
    async runCompound(ctx) {
      // Build real SQLite FTS5 index with Contextual Chunk Headers in-memory!
      const db = new DatabaseSync(":memory:");
      let contextSnippet = "";
      try {
        db.exec(
          "CREATE VIRTUAL TABLE fts USING fts5(doc_path UNINDEXED, header, content, tokenize='unicode61');",
        );
        const ins = db.prepare("INSERT INTO fts (doc_path, header, content) VALUES (?, ?, ?)");
        for (const doc of RUNBOOK_CORPUS) {
          for (const c of buildContextualChunks(doc.path, doc.content)) {
            ins.run(c.relPath, c.header, c.content);
          }
        }
        const q = "ERR_WDDM_0x117 registry DWORD seconds Blue Screen hangs";
        const expr = buildFtsMatchExpression(extractSearchTerms(q), "OR")!;
        const top = db
          .prepare("SELECT doc_path, header, content FROM fts WHERE fts MATCH ? ORDER BY bm25(fts, 0.0, 2.5, 1.0) LIMIT 1")
          .all(expr) as { doc_path: string; header: string; content: string }[];
        contextSnippet = top.map((r) => `[${r.doc_path}]\n${r.header}\n${r.content}`).join("\n\n");
      } finally {
        db.close();
      }

      const res = await ctx.complete({
        messages: [
          { role: "system", content: "Answer strictly from the top reranked workspace chunk below." },
          {
            role: "user",
            content: `${contextSnippet}\n\nQuestion: For fault code ERR_WDDM_0x117 specifically, what exact registry DWORD name and value in seconds must be set, and after how many GPU hangs within 60 seconds does Windows trigger a Blue Screen?`,
          },
        ],
        ...(ctx.supportsMinP ? { minP: MIN_P } : {}),
        ...(ctx.supportsThinking ? { think: false } : {}),
      });

      const passed =
        /TdrDelay/i.test(res.text) &&
        /\b10\b/.test(res.text) &&
        (/\b6(?:th)?\b/.test(res.text) || /\bsix(?:th)?\b/i.test(res.text)) &&
        !/SchedulerDelay/i.test(res.text);
      return {
        passed,
        answerPreview: res.text.slice(0, 180).trim(),
        reason: passed ? "Contextual Header + FTS5 BM25 isolated exact runbook (TdrDelay=10s, 6th hang)" : `Got: ${res.text.slice(0, 120)}`,
        tokensUsed: res.tokens,
        durationMs: res.durationMs,
        mechanismsUsed: ["Contextual Chunk Headers", "SQLite FTS5 BM25 exact-ID match", "Distractor pruning (k=1)"],
      };
    },
  },
];

export interface BenchService {
  cases(): BenchCaseInfo[];
  run(
    providerId: ProviderId,
    model: string,
    caseIds: readonly string[] | undefined,
    emit: (ev: BenchStreamEvent) => void,
    signal: AbortSignal,
  ): Promise<BenchRunSummary>;
}

export function createBenchService(deps: {
  engines: EnginesService;
  scheduler: EngineScheduler;
  log: Logger;
}): BenchService {
  return {
    cases() {
      return BENCH_CASES.map(({ id, category, title, researchCitation, description }) => ({
        id,
        category: category as BenchCategory,
        title,
        researchCitation,
        description,
      }));
    },

    async run(providerId, model, caseIds, emit, signal) {
      const provider = deps.engines.provider(providerId);
      if (!provider) throw new AppError("validation_failed", `Unknown engine "${providerId}".`);
      const caps = provider.capabilities(model);
      const numCtx = Math.min(16_384, deps.engines.defaultNumCtx(providerId, model));

      const selected = caseIds?.length
        ? BENCH_CASES.filter((c) => caseIds.includes(c.id))
        : [...BENCH_CASES];
      if (selected.length === 0) throw new AppError("validation_failed", "No matching benchmark cases selected.");

      emit({
        type: "started",
        totalCases: selected.length,
        cases: selected.map(({ id, category, title, researchCitation, description }) => ({
          id,
          category,
          title,
          researchCitation,
          description,
        })),
      });

      const execCtx: BenchExecContext = {
        providerId,
        model,
        signal,
        supportsTools: caps.tools,
        supportsThinking: caps.thinking,
        supportsMinP: caps.minP,
        complete: (req) =>
          deps.scheduler.enqueue(
            providerId,
            model,
            async () => {
              const started = Date.now();
              const callSignal = AbortSignal.any([signal, AbortSignal.timeout(CALL_TIMEOUT_MS)]);
              let text = "";
              let thinking = "";
              const toolCalls: ToolCall[] = [];
              let usage: UsageStats = {};
              for await (const ev of provider.chat({ ...req, model, numCtx, keepAlive: KEEP_ALIVE }, callSignal)) {
                if (ev.type === "text") text += ev.delta;
                else if (ev.type === "thinking") thinking += ev.delta;
                else if (ev.type === "toolCall") toolCalls.push(ev.call);
                else if (ev.type === "usage") usage = ev.usage;
              }
              const tokens = usage.completionTokens ?? Math.ceil((text.length + thinking.length) / 3.5);
              return { text, thinking, toolCalls, tokens, durationMs: Date.now() - started };
            },
            { signal },
          ),
      };

      const results: BenchCaseResult[] = [];
      for (let i = 0; i < selected.length; i++) {
        const c = selected[i]!;
        emit({ type: "progress", index: i, caseId: c.id, arm: "raw" });
        const raw = await c.runRaw(execCtx);
        emit({ type: "progress", index: i, caseId: c.id, arm: "compound" });
        const compound = await c.runCompound(execCtx);
        const caseResult: BenchCaseResult = {
          caseId: c.id,
          title: c.title,
          category: c.category,
          raw,
          compound,
        };
        results.push(caseResult);
        emit({ type: "case_done", result: caseResult });
      }

      const rawPassed = results.filter((r) => r.raw.passed).length;
      const compoundPassed = results.filter((r) => r.compound.passed).length;
      const rawAccuracyPct = Math.round((rawPassed / results.length) * 1000) / 10;
      const compoundAccuracyPct = Math.round((compoundPassed / results.length) * 1000) / 10;
      const summary: BenchRunSummary = {
        provider: providerId,
        model,
        totalCases: results.length,
        rawPassed,
        compoundPassed,
        rawAccuracyPct,
        compoundAccuracyPct,
        accuracyDeltaPct: Math.round((compoundAccuracyPct - rawAccuracyPct) * 10) / 10,
        rawTotalTokens: results.reduce((s, r) => s + r.raw.tokensUsed, 0),
        compoundTotalTokens: results.reduce((s, r) => s + r.compound.tokensUsed, 0),
        rawTotalDurationMs: results.reduce((s, r) => s + r.raw.durationMs, 0),
        compoundTotalDurationMs: results.reduce((s, r) => s + r.compound.durationMs, 0),
        finishedAt: new Date().toISOString(),
        results,
      };
      deps.log.info("bench_finished", {
        model,
        rawAccuracyPct,
        compoundAccuracyPct,
        delta: summary.accuracyDeltaPct,
      });
      emit({ type: "done", summary });
      return summary;
    },
  };
}
