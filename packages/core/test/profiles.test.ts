import { describe, expect, it } from "vitest";
import {
  GENERIC_PROFILE,
  MOVEMENT_PROFILES,
  MovementProfile,
  adaptMessagesToProfile,
  applyProfile,
  profileTag,
  resolveProfile,
  withRoleInstructions,
  type ChatRequest,
  type ProfileOverride,
} from "../src/index.ts";

const caps = { minP: true, samplers: true };
const base: ChatRequest = {
  model: "qwen3:8b",
  messages: [
    { role: "system", content: "Be brief." },
    { role: "user", content: "Hi" },
  ],
};

describe("profile table", () => {
  it("is valid data", () => {
    for (const p of [GENERIC_PROFILE, ...MOVEMENT_PROFILES]) expect(MovementProfile.safeParse(p).success).toBe(true);
  });

  it.each([
    ["qwen3.8:27b-q4_K_M", undefined, "qwen3.8"],
    ["hf.co/Qwen/Qwen3.5-27B-GGUF:Q4_K_M", undefined, "qwen3.5"],
    ["qwen3:8b", undefined, "qwen3"],
    ["deepseek-r1:14b", undefined, "deepseek-r1"],
    ["gemma3:12b", undefined, "gemma"],
    ["gemma4:31b", undefined, "gemma4"],
    ["my-finetune:latest", "gemma3", "gemma"],
    ["llama3.1:8b", "llama", "generic"],
  ])("resolves %s (family %s) to %s", (model, family, id) => {
    expect(resolveProfile(model, family).id).toBe(id);
  });
});

describe("applyProfile", () => {
  it("sends the Qwen3 thinking sampler from the card, with min_p 0", () => {
    const out = applyProfile({ ...base, think: true }, resolveProfile("qwen3:8b"), caps);
    expect(out).toMatchObject({ temperature: 0.6, topP: 0.95, topK: 20, minP: 0 });
  });

  it("switches to the instruct sampler when thinking is off", () => {
    const out = applyProfile({ ...base, think: false }, resolveProfile("qwen3:8b"), caps);
    expect(out).toMatchObject({ temperature: 0.7, topP: 0.8, topK: 20, minP: 0 });
  });

  it("never lets a Qwen thinking call run greedy, even when the caller asks for temperature 0", () => {
    const out = applyProfile({ ...base, think: true, temperature: 0 }, resolveProfile("qwen3:8b"), caps);
    expect(out.temperature).toBe(0.6);
  });

  it("keeps an explicit caller temperature in instruct mode", () => {
    expect(applyProfile({ ...base, think: false, temperature: 0.2 }, resolveProfile("qwen3:8b"), caps).temperature).toBe(0.2);
  });

  it("uses the low structured temperature for schema-constrained passes", () => {
    const out = applyProfile({ ...base, think: false, format: { type: "object" } }, resolveProfile("mistral-small3.2:24b"), caps);
    expect(out.temperature).toBe(0.15);
  });

  it("sends only min_p 0.1 for an unknown family, and no other sampler keys", () => {
    const out = applyProfile({ ...base, model: "llama3.1:8b" }, resolveProfile("llama3.1:8b"), caps);
    expect(out.minP).toBe(0.1);
    for (const key of ["temperature", "topP", "topK", "presencePenalty"] as const) expect(out).not.toHaveProperty(key);
  });

  it("drops min_p for engines that don't take it, and top-k/top-p for engines without samplers", () => {
    const out = applyProfile({ ...base, think: true }, resolveProfile("qwen3:8b"), { minP: false, samplers: false });
    expect(out).not.toHaveProperty("minP");
    expect(out).not.toHaveProperty("topK");
    expect(out).not.toHaveProperty("topP");
    expect(out.temperature).toBe(0.6);
  });

  it("layers an accepted override on the family values", () => {
    const override: ProfileOverride = { model: "qwen3:8b", revision: 2, instruct: { temperature: 0.4 }, updatedAt: "2026-12-11T00:00:00Z" };
    const out = applyProfile({ ...base, think: false }, resolveProfile("qwen3:8b"), caps, override);
    expect(out).toMatchObject({ temperature: 0.4, topP: 0.8 });
    expect(profileTag(resolveProfile("qwen3:8b"), "instruct", override)).toBe("qwen3/instruct@1+u2");
  });
});

describe("system-role conventions", () => {
  it("folds the system prompt into the first user turn for Gemma 1–3 and R1 distills", () => {
    for (const model of ["gemma3:12b", "deepseek-r1:14b"]) {
      const out = adaptMessagesToProfile(base.messages, resolveProfile(model));
      expect(out).toEqual([{ role: "user", content: "Be brief.\n\nHi" }]);
    }
  });

  it("leaves native-system families untouched", () => {
    expect(adaptMessagesToProfile(base.messages, resolveProfile("gemma4:31b"))).toEqual(base.messages);
  });

  it("only touches the first user turn", () => {
    const messages = [...base.messages, { role: "assistant" as const, content: "Hello" }, { role: "user" as const, content: "Again" }];
    const out = adaptMessagesToProfile(messages, resolveProfile("gemma3:4b"));
    expect(out.map((m) => m.content)).toEqual(["Be brief.\n\nHi", "Hello", "Again"]);
  });
});

describe("withRoleInstructions", () => {
  it("appends only the matching role's instructions", () => {
    const override: ProfileOverride = { model: "m", revision: 1, instructions: { planner: "Name exact files." }, updatedAt: "x" };
    expect(withRoleInstructions("Plan.", "planner", override)).toBe("Plan.\nName exact files.");
    expect(withRoleInstructions("Report.", "report", override)).toBe("Report.");
  });
});
