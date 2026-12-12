import { z } from "zod";
import { ProviderId } from "./schemas.ts";

/** The user's writing voice (ADR-0013): their own samples, measured in code, plus a description they can edit. */

export const VoiceStats = z.strictObject({
  samples: z.number().int().nonnegative(),
  words: z.number().int().nonnegative(),
  avgSentenceWords: z.number().nonnegative(),
  sentenceWordsStdev: z.number().nonnegative(),
  contractionsPer100: z.number().nonnegative(),
  exclamationsPer100Sentences: z.number().nonnegative(),
  questionsPer100Sentences: z.number().nonnegative(),
  dashesPer100Sentences: z.number().nonnegative(),
  avgParagraphSentences: z.number().nonnegative(),
  spelling: z.enum(["british", "american", "unclear"]),
  greetings: z.array(z.string()),
  signOffs: z.array(z.string()),
  usesEmoji: z.boolean(),
});
export type VoiceStats = z.infer<typeof VoiceStats>;

export const VoiceSample = z.strictObject({
  id: z.string().uuid(),
  kind: z.enum(["email", "writing"]),
  text: z.string(),
  source: z.enum(["pasted", "gmail"]),
  createdAt: z.string(),
});
export type VoiceSample = z.infer<typeof VoiceSample>;

export const VoiceState = z.strictObject({
  samples: z.array(VoiceSample),
  stats: VoiceStats.nullable(),
  /** The measured style as the rules the model is given. */
  rules: z.array(z.string()),
  description: z.string(),
  /** Enough writing to go on: about 300 words. */
  ready: z.boolean(),
});
export type VoiceState = z.infer<typeof VoiceState>;

export const AddVoiceSampleBody = z.strictObject({ kind: z.enum(["email", "writing"]), text: z.string().trim().min(40, "A sample needs at least a few sentences.").max(20_000) });
export type AddVoiceSampleBody = z.infer<typeof AddVoiceSampleBody>;

export const VoiceDescriptionBody = z.strictObject({ description: z.string().max(2_000) });
export const DescribeVoiceBody = z.strictObject({ provider: ProviderId, model: z.string().min(1).max(200) });
export type DescribeVoiceBody = z.infer<typeof DescribeVoiceBody>;
export const ImportSentMailBody = z.strictObject({ max: z.number().int().min(1).max(50).default(20) });
export const ImportSentMailResult = z.strictObject({ added: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), state: VoiceState });
export type ImportSentMailResult = z.infer<typeof ImportSentMailResult>;
