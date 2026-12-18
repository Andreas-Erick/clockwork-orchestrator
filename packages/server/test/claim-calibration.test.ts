import { describe, expect, it } from "vitest";
import type { ChatStreamEvent } from "@co/core";
import { MIN_CLAIM_VERDICTS, applyClaimCalibration, fitClaimCalibration } from "../src/regulator.ts";
import { bootApp, fakeOllama, ndjson, postJson, readSse } from "./harness.ts";

describe("calibrating claim probabilities from the user's corrections", () => {
  /** An overconfident model: it says 0.97 when right half the time, and 0.05 when nearly always right to doubt. */
  const samples = Array.from({ length: 120 }, (_, i) => (i % 2 ? { probability: 0.97, supported: i % 4 === 1 } : { probability: 0.05, supported: i % 24 === 0 }));

  it("waits for enough corrections of both kinds", () => {
    expect(fitClaimCalibration(samples.slice(0, MIN_CLAIM_VERDICTS - 1))).toBeNull();
    expect(fitClaimCalibration(samples.map((s) => ({ ...s, supported: true })))).toBeNull();
    expect(applyClaimCalibration(null, 0.97)).toBe(0.97);
  });

  it("pulls an overconfident probability to the rate the user confirmed", () => {
    const fit = fitClaimCalibration(samples);
    expect(applyClaimCalibration(fit, 0.97)).toBeCloseTo(0.5, 1);
    expect(applyClaimCalibration(fit, 0.05)).toBeLessThan(0.15);
  });

  it("ignores answers that would turn the model's reading upside down", () => {
    expect(fitClaimCalibration(samples.map((s) => ({ ...s, supported: s.probability < 0.5 })))).toBeNull();
  });

  it("stores one answer per statement, and only for statements that were checked", async () => {
    const { app } = await bootApp({
      ollama: fakeOllama({ chat: (_req, raw, res) => void res.end(ndjson([{ message: { content: (JSON.parse(raw) as { logprobs?: boolean }).logprobs ? "yes" : "The cohort was 41 animals [page 1]." } }, { done: true, eval_count: 1 }])) }),
    });
    const id = ((await (await postJson(app, "/api/conversations", {})).json()) as { conversation: { id: string } }).conversation.id;
    const events = await readSse<ChatStreamEvent>(
      await postJson(app, `/api/conversations/${id}/messages`, { content: "Summarise this", provider: "ollama", model: "m", effort: "instant", attachment: { name: "a.pdf", content: "[page 1]\nThe cohort was 41 animals." } }),
    );
    const done = events.find((e) => e.type === "done");
    const message = done?.type === "done" ? done.message : undefined;
    const claim = message?.receipt?.claimCheck?.claims[0]?.claim;
    expect(claim).toBe("The cohort was 41 animals [page 1].");
    const answer = (c: string | undefined, supported: boolean) => postJson(app, "/api/claim-verdicts", { messageId: message?.id, claim: c, supported });
    expect((await answer(claim, false)).status).toBe(204);
    expect((await answer(claim, true)).status).toBe(204);
    expect((await answer("Something else entirely.", true)).status).toBe(404);
    expect(app.store.database.prepare("SELECT supported FROM claim_verdicts").all()).toEqual([{ supported: 1 }]);
  });
});
