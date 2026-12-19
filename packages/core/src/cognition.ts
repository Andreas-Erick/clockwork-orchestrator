import type { CognitiveEffort, ResolvedEffort, ThinkParam } from "./schemas.ts";

/**
 * Cognitive steering and test-time compute controls ([MI] p.8–9, 15–17; [MS] p.4):
 * - Routine queries suffer the Overthinking Penalty (100–700+ redundant thinking tokens, lower accuracy).
 * - Multi-hop math, debugging, and constraint reasoning benefit from capped thinking (~1.5K balanced, ~6K deep).
 * - Never leave thinking uncapped at 16K+ (7.55x negative-to-positive flip ratio).
 * - Strip manual "think step-by-step" CoT prompts when calling native thinking models.
 * - Detect live hesitation + answer oscillation (>2 flips) for early-exit truncation.
 * - Support s1 decode-time "Wait" budget forcing on premature </think> in deep mode.
 */

export const INSTANT_MAX_TOKENS = 4_096;
export const BALANCED_THINKING_BUDGET = 2_048;
export const DEEP_THINKING_BUDGET = 6_144;
export const CONCISE_COT_DIRECTIVE =
  "Reason concisely: focus only on key steps and intermediate results without verbose filler.";

export interface EffortDecision {
  readonly requested: CognitiveEffort;
  readonly resolved: ResolvedEffort;
  readonly thinkParam: ThinkParam | undefined;
  readonly thinkingBudgetTokens: number;
  readonly maxOutputTokens: number | undefined;
  readonly savedTokensEstimate: number;
  readonly reason: string;
  readonly suggestPal: boolean;
  readonly applyConciseCot: boolean;
}

const HARD_REASONING_PATTERNS: readonly { pattern: RegExp; label: string; weight: number }[] = [
  { pattern: /\b(prove|proof|theorem|lemma|induction|invariant|contradiction|complexity|np-hard|asymptotic)\b/i, label: "formal reasoning", weight: 3 },
  { pattern: /\b(debug|race condition|deadlock|memory leak|stack trace|segfault|off-by-one|root cause|bug)\b/i, label: "debugging analysis", weight: 3 },
  { pattern: /\b(architect|trade-?offs?|compare and contrast|design a system|concurrency|distributed)\b/i, label: "architectural synthesis", weight: 2 },
  { pattern: /\b(solve|equation|integral|derivative|probability|bayes|matrix|eigen|optimize|constraint)\b/i, label: "mathematical problem", weight: 3 },
  { pattern: /```[\s\S]{80,}```/, label: "code block inspection", weight: 2 },
  { pattern: /(?:^|\n)\s*(?:\d+\.|[-*])\s+.+(?:\n\s*(?:\d+\.|[-*])\s+.+){2,}/, label: "multi-constraint specification", weight: 2 },
];

const QUANT_OR_DATA_PATTERN =
  /(?:\d+(?:[.,]\d+)?\s*(?:%|\$|€|£|gb|mb|ms|tok\/s|x|\+|-|\*|\/|\^)\s*\d+)|(?:\b(?:calculate|compute|sum|average|median|variance|compound|amortiz|csv|sql|table|regex|parse json|date diff|days between)\b)/i;

const TRIVIAL_PATTERNS =
  /^(?:hi|hello|hey|thanks|thank you|ok|okay|summarize|translate|rewrite|shorten|paraphrase|format|fix typos?|what is|who is|define|list \d+)\b/i;

const ABOUT_WRITING = /\b(?:summari[sz]e|summary|sum up|tl;?dr|overview|key (?:points|findings|takeaways)|main points|translate|rewrite|rephrase|proofread|write|draft|reply|shorten)\b/i;
const COMBINES =
  /\b(?:compare[ds]?|comparison|contrast|differ(?:s|ent|ence|ences)?|versus|vs|both|between|combined?|overall|in total|total|altogether|sum|left|remain(?:s|ing)?|more than|less than|largest|smallest|highest|lowest|most|least|best|worst|earliest|latest|actually|really|in the end|consistent|contradict\w*|agree|conflict\w*|why|explain|how (?:many|much|long|large|big)|if|suitable|eligible|qualif(?:y|ies)|on what date|by what date)\b/i;

/** A question about a given text whose answer usually needs several places in it, not one lookup. */
const combinesSource = (question: string): boolean => COMBINES.test(question) && !ABOUT_WRITING.test(question);

/**
 * The setting to send. An engine replaces a level the model doesn't have with the model's own default, silently, so
 * only listed ones are sent. "xhigh" and "max" come last: they are meant to run far past the app's thinking limit.
 */
function thinkLevel(effort: "balanced" | "deep", levels: boolean | readonly (boolean | string)[]): ThinkParam {
  if (typeof levels === "boolean") return levels ? (effort === "balanced" ? "low" : "high") : true;
  const order = effort === "balanced" ? (["low", "medium", "high", "xhigh", "max"] as const) : (["high", "medium", "low", "xhigh", "max"] as const);
  return order.find((l) => levels.includes(l)) ?? true;
}

export function classifyCognitiveEffort(
  prompt: string,
  requested: CognitiveEffort,
  supportsThinking: boolean,
  /** Settings the model accepts; a backend that can't say gets true for named levels, false for on/off only. */
  levels: boolean | readonly (boolean | string)[] = false,
  /** A document or passages go with the question: Auto then thinks when the answer needs more than one place in them. */
  hasSource = false,
): EffortDecision {
  const trimmed = prompt.trim();
  const suggestPal = QUANT_OR_DATA_PATTERN.test(trimmed);

  let resolved: ResolvedEffort;
  let reason: string;

  if (requested !== "auto") {
    resolved = requested;
    reason = `Manual ${requested} mode selected`;
  } else {
    let score = 0;
    const matched: string[] = [];
    for (const rule of HARD_REASONING_PATTERNS) {
      if (rule.pattern.test(trimmed)) {
        score += rule.weight;
        matched.push(rule.label);
      }
    }
    if (trimmed.length > 1_200) {
      score += 2;
      matched.push("long multi-part input");
    } else if (trimmed.length > 450) {
      score += 1;
    }
    if (TRIVIAL_PATTERNS.test(trimmed) && score < 3) {
      score = 0;
    }
    if (hasSource && score < 2 && combinesSource(trimmed)) {
      score = 2;
      matched.unshift("combines parts of your text");
    }

    if (score >= 4) {
      resolved = "deep";
      reason = `Auto -> Deep (${matched.slice(0, 2).join(", ") || "multi-step complexity"})`;
    } else if (score >= 2 || suggestPal) {
      resolved = "balanced";
      reason = `Auto -> Balanced (${matched[0] ?? (suggestPal ? "quantitative/structured query" : "moderate complexity")})`;
    } else {
      resolved = "instant";
      reason = "Auto -> Instant (routine query; skipped redundant thinking overhead)";
    }
  }

  if (!supportsThinking) {
    return {
      requested,
      resolved,
      thinkParam: undefined,
      thinkingBudgetTokens: 0,
      maxOutputTokens: resolved === "instant" ? INSTANT_MAX_TOKENS : undefined,
      savedTokensEstimate: 0,
      reason: resolved === "instant" ? reason : `${reason} (concise CoT on non-thinking model)`,
      suggestPal,
      applyConciseCot: resolved !== "instant",
    };
  }

  if (resolved === "instant") {
    return {
      requested,
      resolved,
      thinkParam: false,
      thinkingBudgetTokens: 0,
      maxOutputTokens: INSTANT_MAX_TOKENS,
      // [MS] p.4: LRMs emit 100–700+ redundant thinking tokens (~420 median) on elementary queries.
      savedTokensEstimate: 420,
      reason,
      suggestPal,
      applyConciseCot: false,
    };
  }

  if (resolved === "balanced") {
    return {
      requested,
      resolved,
      thinkParam: thinkLevel("balanced", levels),
      thinkingBudgetTokens: BALANCED_THINKING_BUDGET,
      maxOutputTokens: BALANCED_THINKING_BUDGET + 3_072,
      savedTokensEstimate: 0,
      reason,
      suggestPal,
      applyConciseCot: false,
    };
  }

  return {
    requested,
    resolved: "deep",
    thinkParam: thinkLevel("deep", levels),
    thinkingBudgetTokens: DEEP_THINKING_BUDGET,
    maxOutputTokens: DEEP_THINKING_BUDGET + 4_096,
    savedTokensEstimate: 0,
    reason,
    suggestPal,
    applyConciseCot: false,
  };
}

const MANUAL_COT_PATTERNS: readonly RegExp[] = [
  /\b(?:let'?s\s+)?think\s+step[- ]by[- ]step[.!]?\s*/gi,
  /\bplease\s+reason\s+step[- ]by[- ]step[.!]?\s*/gi,
  /\bshow\s+your\s+chain[- ]of[- ]thought\s+step[- ]by[- ]step[.!]?\s*/gi,
];

/**
 * [MI] p.8–9: Explicit "think step-by-step" instructions degrade or bloat native thinking models.
 */
export function sanitizePromptForThinkingModel(prompt: string, thinkingActive: boolean): { text: string; sanitized: boolean } {
  if (!thinkingActive) return { text: prompt, sanitized: false };
  let next = prompt;
  for (const pat of MANUAL_COT_PATTERNS) {
    next = next.replace(pat, "");
  }
  next = next.trim();
  if (!next || next === prompt.trim()) return { text: prompt, sanitized: false };
  return { text: next, sanitized: true };
}

export interface StreamGuardVerdict {
  readonly shouldEarlyExit: boolean;
  readonly reason: string | null;
  readonly estimatedThinkingTokens: number;
  readonly hesitationCount: number;
  readonly oscillationCount: number;
}

const HESITATION_REGEX = /\b(?:wait,?\s|actually,?\s|hold on|let me reconsider|on second thought|no,\s*wait|hmm,?\s*wait)\b/gi;
const CANDIDATE_CONCLUSION_REGEX =
  /(?:final answer|therefore,?\s+the answer|so the answer|answer is|equals|=)\s*[:=]?\s*([+-]?\d+(?:\.\d+)?%?|\b(?:true|false|yes|no|[A-D])\b)/gi;

/**
 * [MI] p.16–17: Live detection of overthinking crossover, >2 answer oscillations, or degenerate repetition loops.
 */
export function analyzeThinkingStream(thinking: string, thinkingBudgetTokens: number): StreamGuardVerdict {
  const estimatedThinkingTokens = Math.ceil(thinking.length / 3.5);
  const hesitations = thinking.match(HESITATION_REGEX) ?? [];
  const hesitationCount = hesitations.length;

  const distinctTransitions: string[] = [];
  let match: RegExpExecArray | null;
  CANDIDATE_CONCLUSION_REGEX.lastIndex = 0;
  while ((match = CANDIDATE_CONCLUSION_REGEX.exec(thinking)) !== null) {
    const normalized = (match[1] ?? "").trim().toLowerCase();
    if (normalized && distinctTransitions.at(-1) !== normalized) {
      distinctTransitions.push(normalized);
    }
  }
  const oscillationCount = Math.max(0, distinctTransitions.length - 1);

  if (thinkingBudgetTokens > 0 && estimatedThinkingTokens >= thinkingBudgetTokens) {
    return {
      shouldEarlyExit: true,
      reason: `Reached ${thinkingBudgetTokens.toLocaleString("en-US")}-token adaptive thinking cap (overthinking guard)`,
      estimatedThinkingTokens,
      hesitationCount,
      oscillationCount,
    };
  }

  // >2 intermediate answer oscillations + heavy hesitation predicts negative self-sabotage flips ([MI] p.17).
  if (oscillationCount >= 3 && hesitationCount >= 4 && estimatedThinkingTokens >= 450) {
    return {
      shouldEarlyExit: true,
      reason: `Detected ${oscillationCount} answer oscillations across ${hesitationCount} hesitation pivots`,
      estimatedThinkingTokens,
      hesitationCount,
      oscillationCount,
    };
  }

  // Degenerate tail repetition loop (e.g. sub-4-bit quant repeating a 60+ char phrase 4 times consecutively).
  if (thinking.length >= 400) {
    const tail = thinking.slice(-360);
    const probe = tail.slice(-72).trim();
    if (probe.length >= 40) {
      let occurrences = 0;
      let idx = 0;
      while ((idx = tail.indexOf(probe, idx)) !== -1) {
        occurrences++;
        idx += probe.length;
      }
      if (occurrences >= 3) {
        return {
          shouldEarlyExit: true,
          reason: "Stopped repetitive thinking loop",
          estimatedThinkingTokens,
          hesitationCount,
          oscillationCount,
        };
      }
    }
  }

  return {
    shouldEarlyExit: false,
    reason: null,
    estimatedThinkingTokens,
    hesitationCount,
    oscillationCount,
  };
}

export const S1_WAIT_PROMPT =
  "Wait — let me double-check edge cases, arithmetic, and assumptions step by step before committing to the final answer.";

/**
 * [MI] p.15: s1 decode-time budget forcing. When a model emits </think> prematurely (<180 tokens)
 * on a Deep-tier query, prompt one bounded verification pass (never >2 iterations to avoid loops).
 */
export function shouldForceWaitBudget(
  resolved: ResolvedEffort,
  thinking: string,
  forcedCountSoFar: number,
): boolean {
  if (resolved !== "deep" || forcedCountSoFar >= 1) return false;
  const estTokens = Math.ceil(thinking.trim().length / 3.5);
  return estTokens > 0 && estTokens < 180;
}
