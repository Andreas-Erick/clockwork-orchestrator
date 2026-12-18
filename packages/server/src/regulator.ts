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

/** Corrections needed before a model's claim probabilities are adjusted: fewer would fit noise. */
export const MIN_CLAIM_VERDICTS = 100;
const MIN_CLAIM_PER_OUTCOME = 10;

export interface ClaimCalibration {
  readonly slope: number;
  readonly intercept: number;
}

const logit = (p: number) => {
  const q = Math.min(0.999, Math.max(0.001, p));
  return Math.log(q / (1 - q));
};
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Fits the two numbers that turn a model's P(supported) into the rate the user actually confirmed (Platt scaling). */
export function fitClaimCalibration(samples: readonly { probability: number; supported: boolean }[]): ClaimCalibration | null {
  const yes = samples.filter((s) => s.supported).length;
  if (samples.length < MIN_CLAIM_VERDICTS || yes < MIN_CLAIM_PER_OUTCOME || samples.length - yes < MIN_CLAIM_PER_OUTCOME) return null;
  let slope = 0;
  let intercept = 0;
  // Newton's method on the log-likelihood, with a little ridge so separable data stays finite. A full step can
  // overshoot where the curve is flat, so it is halved until the fit improves.
  const ridge = 0.01;
  const loss = (a: number, b: number) =>
    samples.reduce((sum, s) => {
      const z = (s.supported ? 1 : -1) * (a * logit(s.probability) + b);
      return sum + (z > 0 ? Math.log1p(Math.exp(-z)) : -z + Math.log1p(Math.exp(z)));
    }, (ridge / 2) * ((a - 1) ** 2 + b ** 2));
  for (let step = 0; step < 50; step++) {
    let gs = ridge * (slope - 1);
    let gi = ridge * intercept;
    let hss = ridge;
    let hsi = 0;
    let hii = ridge;
    for (const s of samples) {
      const x = logit(s.probability);
      const p = sigmoid(slope * x + intercept);
      const err = p - (s.supported ? 1 : 0);
      const w = p * (1 - p);
      gs += err * x;
      gi += err;
      hss += w * x * x;
      hsi += w * x;
      hii += w;
    }
    const det = hss * hii - hsi * hsi;
    const ds = (hii * gs - hsi * gi) / det;
    const di = (hss * gi - hsi * gs) / det;
    const before = loss(slope, intercept);
    let t = 1;
    while (t > 1e-4 && loss(slope - t * ds, intercept - t * di) > before) t /= 2;
    slope -= t * ds;
    intercept -= t * di;
    if (Math.abs(ds) + Math.abs(di) < 1e-6) break;
  }
  // A falling curve would mean the model's answers point the wrong way: don't use them to overrule it.
  return Number.isFinite(slope) && Number.isFinite(intercept) && slope > 0 ? { slope, intercept } : null;
}

export const applyClaimCalibration = (c: ClaimCalibration | null, p: number): number => (c ? sigmoid(c.slope * logit(p) + c.intercept) : p);

export interface Regulator {
  /** Stores the user's answer to one claim verdict; a second answer to the same claim replaces the first. */
  recordClaimVerdict(v: { messageId: string; claim: string; provider: ProviderId; model: string; probability: number; supported: boolean }): void;
  calibrateClaim(provider: ProviderId, model: string, probability: number): number;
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
  const claimStmt = {
    upsert: db.prepare(
      "INSERT INTO claim_verdicts (message_id, claim, provider, model, probability, supported, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (message_id, claim) DO UPDATE SET supported = excluded.supported, created_at = excluded.created_at",
    ),
    samples: db.prepare("SELECT probability, supported FROM claim_verdicts WHERE provider = ? AND model = ?"),
  };
  const claimFits = new Map<string, ClaimCalibration | null>();
  const stats = (provider: ProviderId, model: string): CalibrationStats =>
    summarizeCalibration(
      provider,
      model,
      (stmt.recent.all(provider, model, WINDOW) as { confidence: number; passed: number }[]).map((r) => ({ confidence: r.confidence, passed: r.passed === 1 })),
    );
  return {
    recordClaimVerdict(v) {
      claimStmt.upsert.run(v.messageId, v.claim, v.provider, v.model, v.probability, v.supported ? 1 : 0, now().toISOString());
      claimFits.delete(`${v.provider}|${v.model}`);
    },
    calibrateClaim(provider, model, probability) {
      const key = `${provider}|${model}`;
      let fit = claimFits.get(key);
      if (fit === undefined) {
        const rows = claimStmt.samples.all(provider, model) as { probability: number; supported: number }[];
        fit = fitClaimCalibration(rows.map((r) => ({ probability: r.probability, supported: r.supported === 1 })));
        claimFits.set(key, fit);
      }
      return applyClaimCalibration(fit, probability);
    },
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
