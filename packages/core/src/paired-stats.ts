/**
 * Statistics for paired comparisons on few cases (ADR-0024). Answers to the same case are related, so cases are the
 * unit: repeats are averaged inside a case first, and only cases are resampled (arXiv 2411.00640, 2512.21326).
 */

/** P(X >= wins) for X ~ Binomial(wins + losses, 0.5): ties are dropped, as in the classic sign test. */
export function signTestP(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  let p = 0;
  let coeff = 1; // C(n, 0)
  for (let k = 0; k <= n; k++) {
    if (k >= wins) p += coeff;
    coeff = (coeff * (n - k)) / (k + 1);
  }
  return p / 2 ** n;
}

/** Two-sided: how surprising a split at least this uneven would be if both sides were equally good. */
export const signTestTwoSided = (a: number, b: number): number => Math.min(1, 2 * signTestP(Math.max(a, b), Math.min(a, b)));

/** Small fast generator (mulberry32), so a comparison gives the same interval every time it is shown. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface PairedDifference {
  readonly cases: number;
  readonly meanA: number;
  readonly meanB: number;
  /** B minus A, averaged over cases, with a 95% interval. */
  readonly difference: number;
  readonly low: number;
  readonly high: number;
  /** For B: the interval lies above zero, below zero, or includes it. */
  readonly outcome: "better" | "worse" | "unclear";
  /** The smallest true difference a comparison like this would usually (80%) detect; null with too few cases. */
  readonly detectable: number | null;
}

/** Fewer cases than this can't support a verdict, whatever the numbers look like. */
export const MIN_CASES_FOR_VERDICT = 6;
const RESAMPLES = 4_000;

const mean = (xs: readonly number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;

/** 97.5% quantile of Student's t, by the Cornish-Fisher expansion (within 1% from 5 degrees of freedom up). */
function tQuantile(df: number): number {
  const z = 1.959964;
  const z3 = z ** 3;
  const z5 = z ** 5;
  return z + (z3 + z) / (4 * df) + (5 * z5 + 16 * z3 + 3 * z) / (96 * df ** 2) + (3 * z ** 7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * df ** 3);
}

/** Compares two versions on the same cases. Each entry holds one case's scores (0 to 1), one per repeat. */
export function pairedDifference(cases: readonly { readonly a: readonly number[]; readonly b: readonly number[] }[], seed = 1): PairedDifference | null {
  const usable = cases.filter((c) => c.a.length > 0 && c.b.length > 0);
  const n = usable.length;
  if (n === 0) return null;
  const meansA = usable.map((c) => mean(c.a));
  const meansB = usable.map((c) => mean(c.b));
  const diffs = meansB.map((b, i) => b - meansA[i]!);
  const difference = mean(diffs);
  const base = { cases: n, meanA: mean(meansA), meanB: mean(meansB), difference };
  if (n < 2) return { ...base, low: -1, high: 1, outcome: "unclear", detectable: null };

  const random = seededRandom(seed);
  const resampled: number[] = [];
  for (let r = 0; r < RESAMPLES; r++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += diffs[Math.floor(random() * n)]!;
    resampled.push(sum / n);
  }
  resampled.sort((x, y) => x - y);
  // With few cases the plain bootstrap interval is too narrow, so it is stretched the way Student's t stretches z.
  const stretch = (tQuantile(n - 1) / 1.959964) * Math.sqrt(n / (n - 1));
  const at = (q: number) => resampled[Math.min(RESAMPLES - 1, Math.max(0, Math.round(q * (RESAMPLES - 1))))]!;
  const low = Math.max(-1, difference - (difference - at(0.025)) * stretch);
  const high = Math.min(1, difference + (at(0.975) - difference) * stretch);
  const enough = n >= MIN_CASES_FOR_VERDICT;
  const standardError = Math.sqrt(diffs.reduce((s, d) => s + (d - difference) ** 2, 0) / (n - 1) / n);
  return {
    ...base,
    low,
    high,
    outcome: !enough ? "unclear" : low > 0 ? "better" : high < 0 ? "worse" : "unclear",
    detectable: enough ? Math.min(1, (tQuantile(n - 1) + 0.8416) * standardError) : null,
  };
}
