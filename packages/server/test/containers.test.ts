import { mkdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { containerArgs, createContainerService, type ContainerService } from "../src/containers.ts";
import { createLogger } from "../src/log.ts";
import { fakeDocker, type FakeDockerState } from "./fake-docker.ts";
import { onCleanup, tempDir } from "./harness.ts";

const log = createLogger({ level: "error", domain: "test", write: () => undefined });
const live = () => new AbortController().signal;

function setup(state: Partial<FakeDockerState> = {}) {
  const docker = fakeDocker(tempDir("co-docker-"), state);
  const service: ContainerService = createContainerService({ docker: docker.program, owner: "me", log });
  onCleanup(() => service.dispose());
  return { docker, service };
}

const args = (over: Partial<Parameters<typeof containerArgs>[0]> = {}) =>
  containerArgs({ name: "co-1", owner: "me", env: "node", folder: "C:\\work", argv: ["npm", "test"], internet: false, hasGit: false, user: null, ...over });
/** The value that follows an option. */
const valueOf = (list: string[], option: string) => list[list.indexOf(option) + 1];
const valuesOf = (list: string[], option: string) => list.flatMap((a, i) => (a === option ? [list[i + 1]!] : []));

describe("containerArgs", () => {
  it("locks the container down and ends with the image and the command", () => {
    const a = args();
    expect(a).toEqual(expect.arrayContaining(["--rm", "--init"]));
    expect(valueOf(a, "--pull")).toBe("never");
    expect(valueOf(a, "--cap-drop")).toBe("ALL");
    expect(valueOf(a, "--security-opt")).toBe("no-new-privileges");
    expect(valueOf(a, "--memory")).toBe("4g");
    expect(valueOf(a, "--pids-limit")).toBe("512");
    expect(valueOf(a, "--workdir")).toBe("/work");
    expect(a.slice(-3)).toEqual(["node:24-bookworm-slim", "npm", "test"]);
    expect(args({ env: "python" })).toContain("python:3-slim-bookworm");
  });

  it("has no network unless internet was allowed", () => {
    expect(valueOf(args(), "--network")).toBe("none");
    expect(args({ internet: true })).not.toContain("--network");
  });

  it("passes only its own environment values", () => {
    expect(valuesOf(args(), "--env").sort()).toEqual(["HOME=/tmp", "PIP_USER=1", "PYTHONUSERBASE=/work/.container-python"]);
  });

  it("mounts the folder, and .git read-only when there is one", () => {
    expect(valuesOf(args(), "--mount")).toEqual(["type=bind,source=C:\\work,target=/work"]);
    expect(valuesOf(args({ hasGit: true }), "--mount")[1]).toBe(`type=bind,source=${path.join("C:\\work", ".git")},target=/work/.git,readonly`);
  });

  it("quotes a folder name that would otherwise split the mount", () => {
    expect(valuesOf(args({ folder: "C:\\Aé, b\\x" }), "--mount")).toEqual(['type=bind,"source=C:\\Aé, b\\x",target=/work']);
    expect(valuesOf(args({ folder: '/home/a"b' }), "--mount")).toEqual(['type=bind,"source=/home/a""b",target=/work']);
  });

  it("runs as the given user", () => {
    expect(args()).not.toContain("--user");
    expect(valueOf(args({ user: "1000:1000" }), "--user")).toBe("1000:1000");
  });
});

describe("whether Docker is ready", () => {
  it.each([
    [{}, null],
    [{ running: false }, "not_running"],
    [{ osType: "windows" }, "windows_containers"],
    [{ host: "tcp://10.0.0.5:2376" }, "other_computer"],
    [{ host: "ssh://me@server" }, "other_computer"],
    [{ host: "unix:///var/run/docker.sock" }, null],
    [{ images: ["python:3-slim-bookworm"] }, "image_missing"],
  ] as const)("%j gives %s", async (state, problem) => {
    expect(await setup(state as Partial<FakeDockerState>).service.problem("node")).toBe(problem);
  });

  it("says when Docker isn't installed", async () => {
    const service = createContainerService({ docker: { command: path.join(tempDir("co-none-"), "docker"), prefix: [] }, owner: "me", log });
    expect(await service.problem("node")).toBe("not_installed");
    expect((await service.status()).problem).toBe("not_installed");
  });
});

describe("downloading an image", () => {
  it("shows the download and then the image", async () => {
    const { service, docker } = setup({ images: [], holdPull: true });
    expect((await service.status()).images).toEqual({ node: "missing", python: "missing" });
    service.download("node");
    service.download("node");
    expect((await service.status()).images.node).toBe("downloading");
    docker.set({ holdPull: false });
    await vi.waitFor(async () => expect((await service.status()).images).toEqual({ node: "ready", python: "missing" }), { timeout: 5_000 });
    expect(docker.calls().filter((c) => c[0] === "pull")).toEqual([["pull", "node:24-bookworm-slim"]]);
  });

  it("keeps the reason when it fails", async () => {
    const { service } = setup({ images: [], pullFails: true });
    service.download("python");
    await vi.waitFor(async () => {
      const s = await service.status();
      expect(s.images.python).toBe("missing");
      expect(s.downloadError).toContain("no space left on device");
    }, { timeout: 5_000 });
  });
});

describe("running a command", () => {
  const run = (service: ContainerService, over: Partial<Parameters<ContainerService["run"]>[0]> = {}) =>
    service.run({ env: "node", folder: tempDir("co-ws-"), argv: ["npm", "test"], internet: false, signal: live(), ...over });

  it("returns the output and the exit code, also when the command fails", async () => {
    const { service, docker } = setup({ run: { output: "2 tests failed", exitCode: 3 } });
    expect(await run(service)).toEqual({ exitCode: 3, killedBy: null, output: "2 tests failed" });
    expect(docker.runs()[0]!.slice(-3)).toEqual(["node:24-bookworm-slim", "npm", "test"]);
  });

  it("protects .git when the folder has one", async () => {
    const { service, docker } = setup();
    const folder = tempDir("co-ws-");
    mkdirSync(path.join(folder, ".git"));
    await run(service, { folder });
    expect(valuesOf(docker.runs()[0]!, "--mount")).toHaveLength(2);
  });

  it("reports Docker's own failure as an error, not as the command's result", async () => {
    const { service } = setup({ run: { output: "Cannot start", exitCode: 125 } });
    await expect(run(service)).rejects.toMatchObject({ code: "engine_error" });
  });

  it("removes the container when the command is cancelled", async () => {
    const { service, docker } = setup({ run: { output: "started", exitCode: 0, hang: true } });
    const ac = new AbortController();
    const result = run(service, { signal: ac.signal });
    const outcome = expect(result).rejects.toMatchObject({ code: "aborted" });
    await vi.waitFor(() => expect(docker.runs()).toHaveLength(1), { timeout: 5_000 });
    ac.abort();
    await outcome;
    expect(docker.calls()).toContainEqual(["rm", "-f", valueOf(docker.runs()[0]!, "--name")]);
  });

  it("removes the container at the time limit", async () => {
    const { service, docker } = setup({ run: { output: "", exitCode: 0, hang: true } });
    const result = await run(service, { timeoutMs: 1_000 });
    expect(result.exitCode).toBeNull();
    expect(result.killedBy).not.toBeNull();
    expect(docker.calls()).toContainEqual(["rm", "-f", valueOf(docker.runs()[0]!, "--name")]);
  });

  it("first clears containers an earlier run of this app left, and no others", async () => {
    const { service, docker } = setup({ leftovers: [{ id: "old1", owner: "me" }, { id: "theirs", owner: "someone" }] });
    await run(service);
    await run(service);
    expect(docker.calls().filter((c) => c[0] === "rm")).toEqual([["rm", "-f", "old1"]]);
    expect(valueOf(docker.runs()[0]!, "--label")).toBe("clockwork.owner=me");
  });
});
