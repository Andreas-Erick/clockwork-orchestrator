import type { DatabaseSync } from "node:sqlite";
import type { CalibrationStats, ProviderId } from "@co/core";

/**
 * The Regulator (research section 6, item 2). A watch is regulated by measuring its rate error. Here each
 * model's stated confidence (exp of the mean token log-probability of its step report or answer) is compared
 * with how often its deterministic checks actually pass. The escalation threshold comes from that measurement,
 * never from a guess: until a model has enough samples of both outcomes, confidence never triggers escalation.
 */
export const MIN_SAMPLES_FOR_THRESHOLD = 8;
const MIN_PER_OUTCOME = 2;
const WINDOW = 200;

export interface Regulator {
  record(sample: { provider: ProviderId; model: string; confidence: number; passed: boolean; source: "bench" | "task" }): void;
  stats(provider: ProviderId, model: string): CalibrationStats;
  all(): CalibrationStats[];
}

export function confidenceFromLogprob(meanLogprob: number | undefined): number | null {
  if (meanLogprob === undefined || !Number.isFinite(meanLogprob)) return null;
  return Math.min(1, Math.max(0, Math.exp(meanLogprob)));
}

/** Pure: summarises (confidence, passed) samples into the Regulator's dial. */
export function summarizeCalibration(provider: ProviderId, model: string, samples: readonly { confidence: number; passed: boolean }[]): CalibrationStats {
  const n = samples.length;
  const mean = (xs: readonly number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const meanConfidence = mean(samples.map((s) => s.confidence));
  const passRate = mean(samples.map((s) => (s.passed ? 1 : 0)));
  const passedConf = samples.filter((s) => s.passed).map((s) => s.confidence);
  const failedConf = samples.filter((s) => !s.passed).map((s) => s.confidence);
  let threshold: number | null = null;
  if (n >= MIN_SAMPLES_FOR_THRESHOLD && passedConf.length >= MIN_PER_OUTCOME && failedConf.length >= MIN_PER_OUTCOME) {
    const p = mean(passedConf);
    const f = mean(failedConf);
    // Only an informative signal sets a threshold: passing work must be more confident than failing work.
    if (p > f) threshold = (p + f) / 2;
  }
  return {
    provider,
    model,
    samples: n,
    meanConfidence,
    passRate,
    overconfidencePct: n ? Math.round((meanConfidence - passRate) * 1000) / 10 : 0,
    escalationThreshold: threshold,
  };
}

export function createRegulator(db: DatabaseSync, now: () => Date = () => new Date()): Regulator {
  const stmt = {
    insert: db.prepare("INSERT INTO calibration_samples (provider, model, confidence, passed, source, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
    recent: db.prepare("SELECT confidence, passed FROM calibration_samples WHERE provider = ? AND model = ? ORDER BY id DESC LIMIT ?"),
    models: db.prepare("SELECT DISTINCT provider, model FROM calibration_samples ORDER BY provider, model"),
  };
  const stats = (provider: ProviderId, model: string): CalibrationStats =>
    summarizeCalibration(
      provider,
      model,
      (stmt.recent.all(provider, model, WINDOW) as { confidence: number; passed: number }[]).map((r) => ({ confidence: r.confidence, passed: r.passed === 1 })),
    );
  return {
    record(sample) {
      const confidence = Math.min(1, Math.max(0, sample.confidence));
      stmt.insert.run(sample.provider, sample.model, confidence, sample.passed ? 1 : 0, sample.source, now().toISOString());
    },
    stats,
    all() {
      return (stmt.models.all() as { provider: ProviderId; model: string }[]).map((r) => stats(r.provider, r.model));
    },
  };
}
