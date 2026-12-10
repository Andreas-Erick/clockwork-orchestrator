import { describe, expect, it } from "vitest";
import { assessPlanRisk, type Plan } from "../src/delegation.ts";

const plan = (...steps: { tools: string[]; check?: Plan["subtasks"][number]["check"] }[]): Plan => ({
  reasoning: "",
  subtasks: steps.map((s) => ({ goal: "Do it", tools: s.tools, check: s.check ?? { kind: "none" } })),
});

describe("assessPlanRisk (lethal trifecta)", () => {
  it("flags reading untrusted content in a run that can also send data out", () => {
    const risk = assessPlanRisk(plan({ tools: ["fs_read"] }, { tools: ["shell"] }));
    expect(risk).toEqual({ trifecta: true, ingestTools: ["fs_read"], egressTools: ["shell"] });
  });

  it("treats an MCP tool as both untrusted input and an outbound channel", () => {
    expect(assessPlanRisk(plan({ tools: ["mcp__tracker__lookup"] })).trifecta).toBe(true);
  });

  it("counts a command acceptance check as an outbound channel", () => {
    expect(assessPlanRisk(plan({ tools: ["fs_search"], check: { kind: "command", argv: ["npm", "test"] } })).egressTools).toEqual(["check command"]);
  });

  it("stays quiet for read-only or write-only plans", () => {
    expect(assessPlanRisk(plan({ tools: ["fs_read", "fs_search"] })).trifecta).toBe(false);
    expect(assessPlanRisk(plan({ tools: ["fs_write", "fs_edit"] })).trifecta).toBe(false);
  });
});
