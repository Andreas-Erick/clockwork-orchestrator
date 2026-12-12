import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { AppError, VoiceSample, type AddVoiceSampleBody, type DescribeVoiceBody, type VoiceState } from "@co/core";
import type { EnginesService } from "./engines.ts";
import type { GmailClient } from "./gmail.ts";
import type { Logger } from "./log.ts";
import type { EngineScheduler } from "./scheduler.ts";
import { measureVoice, ownTextOfSentEmail, pickExcerpts, styleRules, type VoiceProfile } from "./voice.ts";

/** About this much of the user's own writing makes the measurements worth using. */
export const READY_WORDS = 300;
const MAX_SAMPLES = 60;
const DESCRIBE_SAMPLE_CHARS = 12_000;
const MIN_IMPORTED_CHARS = 80;

export const DESCRIBE_PROMPT = [
  "Below are samples of one person's writing. Describe how they write, in 5–7 short bullet points: tone, formality, sentence style, structure, typical openings and closings, and habits they favour or avoid.",
  "Describe style only. Don't quote the samples, don't summarise what they're about, and don't include names or personal details.",
].join(" ");

export interface VoiceService {
  state(): VoiceState;
  addSample(body: AddVoiceSampleBody, source?: VoiceSample["source"]): VoiceSample;
  deleteSample(id: string): boolean;
  setDescription(text: string): void;
  /** Adds the user's own text from their most recent sent emails (quoted history and signatures stripped). */
  importSentMail(gmail: GmailClient, max: number, signal: AbortSignal): Promise<{ added: number; skipped: number }>;
  /** Has a local model describe the samples' style; the result replaces the description, for the user to edit. */
  describe(ref: DescribeVoiceBody, signal: AbortSignal): Promise<string>;
  /** What "My voice" applies, or null with no samples. */
  profile(): VoiceProfile | null;
}

export function createVoiceService(deps: { db: DatabaseSync; engines: EnginesService; scheduler: EngineScheduler; log: Logger }): VoiceService {
  const { db, engines, scheduler } = deps;
  const stmt = {
    list: db.prepare("SELECT id, kind, text, source, created_at FROM voice_samples ORDER BY created_at DESC, id"),
    insert: db.prepare("INSERT INTO voice_samples (id, kind, text, source, created_at) VALUES (?, ?, ?, ?, ?)"),
    remove: db.prepare("DELETE FROM voice_samples WHERE id = ?"),
    exists: db.prepare("SELECT 1 FROM voice_samples WHERE text = ? LIMIT 1"),
    count: db.prepare("SELECT COUNT(*) AS n FROM voice_samples"),
    getSetting: db.prepare("SELECT value FROM voice_settings WHERE key = ?"),
    setSetting: db.prepare("INSERT INTO voice_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"),
  };

  const samples = (): VoiceSample[] =>
    (stmt.list.all() as { id: string; kind: string; text: string; source: string; created_at: string }[]).flatMap((r) => {
      const parsed = VoiceSample.safeParse({ id: r.id, kind: r.kind, text: r.text, source: r.source, createdAt: r.created_at });
      return parsed.success ? [parsed.data] : [];
    });
  const description = () => (stmt.getSetting.get("description") as { value: string } | undefined)?.value ?? "";

  function addSample(body: AddVoiceSampleBody, source: VoiceSample["source"] = "pasted"): VoiceSample {
    if (Number((stmt.count.get() as { n: number }).n) >= MAX_SAMPLES) throw new AppError("validation_failed", `You can keep up to ${MAX_SAMPLES} samples. Delete some first.`);
    const sample = VoiceSample.parse({ id: randomUUID(), kind: body.kind, text: body.text.trim(), source, createdAt: new Date().toISOString() });
    stmt.insert.run(sample.id, sample.kind, sample.text, sample.source, sample.createdAt);
    return sample;
  }

  function state(): VoiceState {
    const all = samples();
    if (all.length === 0) return { samples: [], stats: null, rules: [], description: description(), ready: false };
    const stats = measureVoice(all.map((s) => s.text));
    return { samples: all, stats, rules: styleRules(stats), description: description(), ready: stats.words >= READY_WORDS };
  }

  return {
    state,
    addSample,
    deleteSample: (id) => Number(stmt.remove.run(id).changes) > 0,
    setDescription: (text) => void stmt.setSetting.run("description", text.trim()),

    async importSentMail(gmail, max, signal) {
      const sent = await gmail.search("in:sent", max, signal);
      let added = 0;
      let skipped = 0;
      for (const m of sent) {
        const full = await gmail.read(m.id, signal);
        const own = ownTextOfSentEmail(full.body).slice(0, 20_000);
        if (own.length < MIN_IMPORTED_CHARS || stmt.exists.get(own)) {
          skipped++;
          continue;
        }
        try {
          addSample({ kind: "email", text: own }, "gmail");
          added++;
        } catch (err) {
          if (err instanceof AppError && err.code === "validation_failed") {
            skipped += sent.length - added - skipped;
            break;
          }
          throw err;
        }
      }
      return { added, skipped };
    },

    async describe(ref, signal) {
      const all = samples();
      if (all.length === 0) throw new AppError("validation_failed", "Add a few samples of your writing first.");
      const provider = engines.provider(ref.provider);
      if (!provider) throw new AppError("validation_failed", `Unknown engine "${ref.provider}".`);
      const caps = provider.capabilities(ref.model);
      let budget = DESCRIBE_SAMPLE_CHARS;
      const shown: string[] = [];
      for (const s of all) {
        if (budget <= 0) break;
        const piece = s.text.slice(0, budget);
        shown.push(`<<<\n${piece}\n>>>`);
        budget -= piece.length;
      }
      const text = await scheduler.enqueue(
        ref.provider,
        ref.model,
        async () => {
          let out = "";
          for await (const ev of provider.chat(
            {
              model: ref.model,
              messages: [{ role: "user", content: `${DESCRIBE_PROMPT}\n\n${shown.join("\n")}` }],
              temperature: 0.2,
              maxTokens: 600,
              numCtx: 8_192,
              ...(caps.thinking ? { think: false } : {}),
            },
            AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
          )) {
            if (ev.type === "text") out += ev.delta;
          }
          return out.trim();
        },
        { signal },
      );
      if (!text) throw new AppError("engine_error", "The model returned an empty description.");
      const clipped = text.slice(0, 2_000);
      stmt.setSetting.run("description", clipped);
      return clipped;
    },

    profile() {
      const all = samples();
      if (all.length === 0) return null;
      const stats = measureVoice(all.map((s) => s.text));
      return { stats, description: description(), excerpts: pickExcerpts(all.map((s) => s.text), stats) };
    },
  };
}
