import { describe, expect, it } from "vitest";
import type { ContainerStatus } from "@co/core";
import { commandEditArgs, commandPlace, containerStateText } from "../src/lib/container-view.ts";

const at = (environment: "node" | "python", internet: boolean) => ({ environment, internet, problem: null });
const status = (over: Partial<ContainerStatus> = {}): ContainerStatus => ({ problem: null, images: { node: "ready", python: "missing" }, downloadError: null, ...over });

describe("where a command runs", () => {
  it("names the PC or the container, and whether it has internet", () => {
    expect(commandPlace(undefined, false)).toBe("on this PC");
    expect(commandPlace(at("node", false), false)).toBe("in a container (Node), no internet");
    expect(commandPlace(at("python", false), true)).toBe("in a container (Python), with internet");
  });
});

describe("what an approval sends", () => {
  it("includes internet only for a container", () => {
    expect(commandEditArgs(["npm", "ci"], true, at("node", false))).toEqual({ argv: ["npm", "ci"], internet: true });
    expect(commandEditArgs(["npm", "ci"], false, at("node", true))).toEqual({ argv: ["npm", "ci"], internet: false });
    expect(commandEditArgs(["npm", "ci"], true, undefined)).toEqual({ argv: ["npm", "ci"] });
  });
});

describe("the folder's state line", () => {
  it("puts a Docker problem first, then the image", () => {
    expect(containerStateText(status({ problem: "not_running" }), "node")).toMatch(/Docker isn't running/);
    expect(containerStateText(status(), "node")).toBe("Ready.");
    expect(containerStateText(status(), "python")).toBe("Python isn't downloaded yet.");
    expect(containerStateText(status({ images: { node: "downloading", python: "missing" } }), "node")).toBe("Downloading Node…");
    expect(containerStateText(status({ downloadError: "no space left" }), "python")).toBe("The download didn't finish: no space left");
    expect(containerStateText(null, "node")).toBe("Checking Docker…");
  });
});
