/**
 * Multinomial logistic regression on word counts, in plain TypeScript: enough for sorting email from a few hundred
 * examples, and it trains in well under a second without the GPU.
 */
export type WordCounts = Readonly<Record<string, number>>;

export interface WordModel {
  predict(words: WordCounts): { readonly label: string; readonly probability: number };
}

const EPOCHS = 40;
const RATE = 0.5;
const DECAY = 1e-4;

/** log(1 + count), scaled to length 1, so a long email doesn't outweigh a short one. */
function vector(words: WordCounts): [string, number][] {
  const raw = Object.entries(words).map(([w, n]): [string, number] => [w, Math.log1p(n)]);
  const length = Math.hypot(...raw.map(([, v]) => v)) || 1;
  return raw.map(([w, v]) => [w, v / length]);
}

export function trainWordModel(examples: readonly { readonly words: WordCounts; readonly label: string }[]): WordModel {
  const labels = [...new Set(examples.map((e) => e.label))].sort();
  const index = new Map(labels.map((l, i) => [l, i]));
  const weights = new Map<string, Float64Array>();
  const bias = new Float64Array(labels.length);
  const vectors = examples.map((e) => vector(e.words));

  const probabilities = (x: readonly [string, number][]): Float64Array => {
    const score = Float64Array.from(bias);
    for (const [w, v] of x) {
      const row = weights.get(w);
      if (row) for (let k = 0; k < score.length; k++) score[k]! += row[k]! * v;
    }
    const top = Math.max(...score);
    let sum = 0;
    for (let k = 0; k < score.length; k++) sum += score[k] = Math.exp(score[k]! - top);
    return score.map((s) => s / sum);
  };

  // Visits every example once per pass, away from the order they were stored in.
  const stride = examples.length % 7 === 0 ? 1 : 7;
  for (let epoch = 0; epoch < EPOCHS; epoch++) {
    const rate = RATE / (1 + epoch / 10);
    // A fixed order that differs per pass: no randomness, so the same decisions always give the same model.
    for (let step = 0; step < examples.length; step++) {
      const at = (step * stride + epoch) % examples.length;
      const p = probabilities(vectors[at]!);
      const truth = index.get(examples[at]!.label)!;
      for (let k = 0; k < labels.length; k++) bias[k]! -= rate * 0.1 * (p[k]! - (k === truth ? 1 : 0));
      for (const [w, v] of vectors[at]!) {
        let row = weights.get(w);
        if (!row) weights.set(w, (row = new Float64Array(labels.length)));
        for (let k = 0; k < labels.length; k++) row[k]! -= rate * ((p[k]! - (k === truth ? 1 : 0)) * v + DECAY * row[k]!);
      }
    }
  }

  return {
    predict(words) {
      const p = probabilities(vector(words));
      const best = p.reduce((b, x, k) => (x > p[b]! ? k : b), 0);
      return { label: labels[best] ?? "", probability: p[best] ?? 0 };
    },
  };
}
