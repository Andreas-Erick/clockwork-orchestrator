import { z } from "zod";
import type { Capabilities, ChatMessage, ChatRequest } from "./schemas.ts";

/**
 * Movement Profiles: per-model-family sampling and chat conventions, taken from each lab's model card
 * (docs/research/flagship-research.md 3.2). Data, not code branches. A model whose family is unknown gets the
 * generic profile, which sends only the app's long-standing min_p 0.1 and otherwise leaves the engine defaults.
 */
export const Sampling = z.strictObject({
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  topK: z.number().int().min(0).max(1000).optional(),
  minP: z.number().min(0).max(1).optional(),
  presencePenalty: z.number().min(-2).max(2).optional(),
});
export type Sampling = z.infer<typeof Sampling>;

/** The three prompts a delegated run sends; the Horologist tunes these per model. */
export const PromptRole = z.enum(["planner", "worker", "report"]);
export type PromptRole = z.infer<typeof PromptRole>;

export const MovementProfile = z.strictObject({
  id: z.string().regex(/^[a-z0-9.-]{1,32}$/),
  label: z.string().max(80),
  /** Lower-case substrings matched against the model id and the engine-reported family. First match wins. */
  match: z.array(z.string().min(1)).min(1),
  version: z.number().int().positive(),
  /** How the family takes a system prompt: natively, folded into the first user turn, or not at all. */
  systemRole: z.enum(["native", "fold_into_user", "omit"]),
  thinking: Sampling,
  instruct: Sampling,
  /** Lowest temperature allowed in thinking mode ("do not use greedy decoding" on Qwen cards). */
  thinkingTemperatureFloor: z.number().min(0).max(2).optional(),
  /** Temperature for schema-constrained passes (Ollama structured-output guidance: low temperature). */
  structuredTemperature: z.number().min(0).max(2).optional(),
  source: z.string().url(),
});
export type MovementProfile = z.infer<typeof MovementProfile>;

/** A user's or the Horologist's accepted adjustment on top of a family profile, for one model. */
export const ProfileOverride = z.strictObject({
  model: z.string().min(1).max(200),
  revision: z.number().int().positive(),
  thinking: Sampling.optional(),
  instruct: Sampling.optional(),
  /** Extra instructions appended to a role's system prompt. */
  instructions: z.partialRecord(PromptRole, z.string().max(1500)).optional(),
  note: z.string().max(400).optional(),
  updatedAt: z.string(),
});
export type ProfileOverride = z.infer<typeof ProfileOverride>;

export const GENERIC_PROFILE: MovementProfile = {
  id: "generic",
  label: "Engine defaults",
  match: ["*"],
  version: 1,
  systemRole: "native",
  thinking: { minP: 0.1 },
  instruct: { minP: 0.1 },
  source: "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md",
};

/** Ordered: more specific ids first. Values from the model cards fetched 2026-12-11. */
export const MOVEMENT_PROFILES: readonly MovementProfile[] = [
  {
    id: "qwen3.8",
    label: "Qwen3.8",
    match: ["qwen3.8"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 1.0, topP: 0.95, topK: 20, minP: 0, presencePenalty: 0 },
    instruct: { temperature: 0.7, topP: 0.8, topK: 20, minP: 0, presencePenalty: 1.5 },
    thinkingTemperatureFloor: 0.6,
    structuredTemperature: 0.6,
    source: "https://huggingface.co/Qwen/Qwen3.8-27B",
  },
  {
    id: "qwen3.5",
    label: "Qwen3.5",
    match: ["qwen3.5"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 1.0, topP: 0.95, topK: 20, minP: 0, presencePenalty: 1.5 },
    instruct: { temperature: 0.7, topP: 0.8, topK: 20, minP: 0, presencePenalty: 1.5 },
    thinkingTemperatureFloor: 0.6,
    structuredTemperature: 0.6,
    source: "https://huggingface.co/Qwen/Qwen3.5-27B",
  },
  {
    id: "qwen3",
    label: "Qwen3",
    match: ["qwen3"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 0.6, topP: 0.95, topK: 20, minP: 0 },
    instruct: { temperature: 0.7, topP: 0.8, topK: 20, minP: 0 },
    thinkingTemperatureFloor: 0.6,
    structuredTemperature: 0.6,
    source: "https://huggingface.co/Qwen/Qwen3-8B",
  },
  {
    id: "deepseek-r1",
    label: "DeepSeek-R1 distill",
    match: ["deepseek-r1"],
    version: 1,
    systemRole: "fold_into_user",
    thinking: { temperature: 0.6, topP: 0.95 },
    instruct: { temperature: 0.6, topP: 0.95 },
    thinkingTemperatureFloor: 0.5,
    structuredTemperature: 0.5,
    source: "https://huggingface.co/deepseek-ai/DeepSeek-R1-Distill-Qwen-32B",
  },
  {
    id: "gemma4",
    label: "Gemma 4",
    match: ["gemma4", "gemma-4"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 1.0, topP: 0.95, topK: 64 },
    instruct: { temperature: 1.0, topP: 0.95, topK: 64 },
    structuredTemperature: 0.2,
    source: "https://huggingface.co/google/gemma-4-31B-it",
  },
  {
    id: "gemma",
    label: "Gemma 1–3",
    match: ["gemma"],
    version: 1,
    systemRole: "fold_into_user",
    thinking: {},
    instruct: {},
    structuredTemperature: 0.2,
    source: "https://gemma.ai/get-started/prompt-formatting/",
  },
  {
    id: "mistral-small",
    label: "Mistral Small 3.2",
    match: ["mistral-small"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 0.15 },
    instruct: { temperature: 0.15 },
    structuredTemperature: 0.15,
    source: "https://huggingface.co/mistralai/Mistral-Small-3.2-24B-Instruct-2506",
  },
  {
    id: "gpt-oss",
    label: "gpt-oss",
    match: ["gpt-oss"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 1.0, topP: 1.0 },
    instruct: { temperature: 1.0, topP: 1.0 },
    source: "https://github.com/openai/gpt-oss",
  },
  {
    id: "phi4-reasoning",
    label: "Phi-4-reasoning",
    match: ["phi4-reasoning", "phi-4-reasoning"],
    version: 1,
    systemRole: "native",
    thinking: { temperature: 0.8, topP: 0.95, topK: 50 },
    instruct: { temperature: 0.8, topP: 0.95, topK: 50 },
    source: "https://huggingface.co/microsoft/Phi-4-reasoning",
  },
];

export function resolveProfile(modelId: string, family?: string): MovementProfile {
  const haystacks = [modelId.toLowerCase(), (family ?? "").toLowerCase()].filter(Boolean);
  return MOVEMENT_PROFILES.find((p) => p.match.some((m) => haystacks.some((h) => h.includes(m)))) ?? GENERIC_PROFILE;
}

export type ProfileMode = "thinking" | "instruct";

/** A request thinks unless `think` is explicitly off. Engines default thinking models to thinking. */
export function profileModeFor(request: Pick<ChatRequest, "think">): ProfileMode {
  return request.think === false ? "instruct" : "thinking";
}

export function profileTag(profile: MovementProfile, mode: ProfileMode, override?: ProfileOverride | null): string {
  return `${profile.id}/${mode}@${profile.version}${override ? `+u${override.revision}` : ""}`;
}

/**
 * Rewrites system messages for families without a usable system role. Gemma 1–3 have no system turn and the
 * R1 distill card says not to add a system prompt; in both cases the text moves to the start of the first user
 * turn so the instructions still reach the model.
 */
export function adaptMessagesToProfile(messages: readonly ChatMessage[], profile: MovementProfile): ChatMessage[] {
  if (profile.systemRole === "native") return [...messages];
  const system = messages.filter((m) => m.role === "system").map((m) => m.content.trim()).filter(Boolean);
  const rest = messages.filter((m) => m.role !== "system");
  if (profile.systemRole === "omit" || system.length === 0) return rest;
  const firstUser = rest.findIndex((m) => m.role === "user");
  const preamble = system.join("\n\n");
  if (firstUser < 0) return [{ role: "user", content: preamble }, ...rest];
  return rest.map((m, i) => (i === firstUser ? { ...m, content: `${preamble}\n\n${m.content}` } : m));
}

/**
 * Applies a profile to a request. Values the caller set explicitly win over the profile; the thinking-mode
 * temperature floor then applies on top, because a Qwen thinking model must never run greedy.
 */
export function applyProfile(
  request: ChatRequest,
  profile: MovementProfile,
  caps: Pick<Capabilities, "minP" | "samplers">,
  override?: ProfileOverride | null,
): ChatRequest {
  const mode = profileModeFor(request);
  const sampling: Sampling = { ...profile[mode], ...(override?.[mode] ?? {}) };
  if (request.format && profile.structuredTemperature !== undefined) sampling.temperature = profile.structuredTemperature;

  let temperature = request.temperature ?? sampling.temperature;
  if (mode === "thinking" && profile.thinkingTemperatureFloor !== undefined && temperature !== undefined) {
    temperature = Math.max(temperature, profile.thinkingTemperatureFloor);
  }
  const samplers = caps.samplers !== false;
  const topP = request.topP ?? (samplers ? sampling.topP : undefined);
  const topK = request.topK ?? (samplers ? sampling.topK : undefined);
  const presencePenalty = request.presencePenalty ?? (samplers ? sampling.presencePenalty : undefined);
  const minP = caps.minP ? (request.minP ?? sampling.minP) : undefined;

  const { temperature: _t, topP: _p, topK: _k, presencePenalty: _pp, minP: _m, ...rest } = request;
  return {
    ...rest,
    messages: adaptMessagesToProfile(request.messages, profile),
    ...(temperature !== undefined ? { temperature } : {}),
    ...(topP !== undefined ? { topP } : {}),
    ...(topK !== undefined ? { topK } : {}),
    ...(presencePenalty !== undefined ? { presencePenalty } : {}),
    ...(minP !== undefined ? { minP } : {}),
  };
}

/** Appends a model's accepted extra instructions for one role to that role's system prompt. */
export function withRoleInstructions(system: string, role: PromptRole, override?: ProfileOverride | null): string {
  const extra = override?.instructions?.[role]?.trim();
  return extra ? `${system}\n${extra}` : system;
}
