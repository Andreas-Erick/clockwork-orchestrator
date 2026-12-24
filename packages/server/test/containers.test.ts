import { mkdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { containerArgs, createContainerService, type ContainerService } from "../src/containers.ts";
import { createLogger } from "../src/log.ts";
import { fakeDocker, type FakeDockerState } from "./fake-docker.ts";
import type { ContainerStatus, Workspace } from "@co/core";
import type { App } from "../src/app.ts";
import { openStore } from "../src/store.ts";
import { openTaskStore } from "../src/task-store.ts";
import { JSON_HEADERS, bootApp, createWorkspace, fakeOllama, getJson, onCleanup, postJson, startTask, tempDir } from "./harness.ts";

const log = createLogger({ level: "error", domain: "test", write: () => undefined });
const live = () => new AbortController().signal;

function setup(state: Partial<FakeDockerState> = {}) {
  const docker = fakeDocker(tempDir("co-docker-"), state);
  const service: ContainerService = createContainerService({ docker: docker.program, owner: "me", log });
  onCleanup(() => service.dispose());
  return { docker, service };
}

const args = (over: Partial<Parameters<typeof containerArgs>[0]> = {}) =>
  containerArgs({ limitSeconds: 130, name: "co-1", owner: "me", env: "node", folder: "C:\\work", argv: ["npm", "test"], internet: false, hasGit: false, user: null, ...over });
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
    expect(a.slice(-6)).toEqual(["node:24-bookworm-slim", "timeout", "--kill-after=5", "130", "npm", "test"]);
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
    // The container ends by itself a little after the app's own limit, in case the app is gone by then.
    expect(docker.runs()[0]!.slice(-6)).toEqual(["node:24-bookworm-slim", "timeout", "--kill-after=5", "130", "npm", "test"]);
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

  it("has removed the container when the app has closed", async () => {
    const { service, docker } = setup({ run: { output: "", exitCode: 0, hang: true } });
    const ac = new AbortController();
    const outcome = expect(run(service, { signal: ac.signal })).rejects.toMatchObject({ code: "aborted" });
    await vi.waitFor(() => expect(docker.runs()).toHaveLength(1), { timeout: 5_000 });
    ac.abort();
    await service.dispose();
    expect(docker.calls()).toContainEqual(["rm", "-f", valueOf(docker.runs()[0]!, "--name")]);
    await outcome;
  });

  // Only Linux and macOS can show this: on Windows, ending a program can't be ignored.
  it("stops a command that ignores the request to end", async () => {
    const { service, docker } = setup({ run: { output: "", exitCode: 0, hang: true, ignoreSigterm: true } });
    const result = await run(service, { timeoutMs: 1_500 });
    expect(result.killedBy).not.toBeNull();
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

describe("the folder setting", () => {
  const patch = (app: App, id: string, body: unknown) =>
    fetch(`${app.url}/api/workspaces/${id}`, { method: "PATCH", headers: JSON_HEADERS, body: JSON.stringify(body) });
  const folder = async (app: App, id: string) => (await getJson<{ workspaces: Workspace[] }>(app, "/api/workspaces")).workspaces.find((w) => w.id === id)!;

  it("is off for a new folder, and can be turned on and off", async () => {
    const { app } = await bootApp();
    const id = await createWorkspace(app, tempDir("co-ws-"));
    expect((await folder(app, id)).container).toBeNull();
    const on = await patch(app, id, { container: "python" });
    expect(on.status).toBe(200);
    expect(((await on.json()) as { workspace: Workspace }).workspace.container).toBe("python");
    expect((await folder(app, id)).container).toBe("python");
    await patch(app, id, { container: null });
    expect((await folder(app, id)).container).toBeNull();
  });

  it("is kept when the app is opened again", () => {
    const file = path.join(tempDir("co-db-"), "clockwork.db");
    const first = openStore(file);
    const ws = openTaskStore(first.database).createWorkspace({ name: "w", path: "C:\\w", readOnly: false });
    openTaskStore(first.database).setWorkspaceContainer(ws.id, "node");
    first.close();
    const second = openStore(file);
    onCleanup(() => second.close());
    expect(openTaskStore(second.database).getWorkspace(ws.id)!.container).toBe("node");
  });

  it("refuses an unknown environment and an unknown folder", async () => {
    const { app } = await bootApp();
    const id = await createWorkspace(app, tempDir("co-ws-"));
    expect((await patch(app, id, { container: "ruby" })).status).toBe(422);
    expect((await patch(app, "00000000-0000-4000-8000-000000000000", { container: "node" })).status).toBe(404);
  });

  it("can't change while a task is working in the folder", async () => {
    let asked = false;
    const { app } = await bootApp({ ollama: fakeOllama({ chat: () => void (asked = true) }) });
    const id = await createWorkspace(app, tempDir("co-ws-"));
    await startTask(app, id);
    await vi.waitFor(() => expect(asked).toBe(true), { timeout: 5_000 });
    expect((await patch(app, id, { container: "node" })).status).toBe(409);
    expect((await folder(app, id)).container).toBeNull();
  });
});

describe("the container endpoints", () => {
  it("say when Docker isn't installed", async () => {
    const { app } = await bootApp();
    expect(await getJson<ContainerStatus>(app, "/api/containers")).toEqual({ problem: "not_installed", images: { node: "missing", python: "missing" }, downloadError: null });
  });

  it("download an image when asked", async () => {
    const docker = fakeDocker(tempDir("co-docker-"), { images: [] });
    const { app } = await bootApp({ host: { docker: docker.program } });
    expect(docker.calls().some((c) => c[0] === "pull")).toBe(false);
    expect((await postJson(app, "/api/containers/images/node")).status).toBe(202);
    await vi.waitFor(async () => expect((await getJson<ContainerStatus>(app, "/api/containers")).images.node).toBe("ready"), { timeout: 5_000 });
    expect((await postJson(app, "/api/containers/images/ruby")).status).toBe(404);
  });
});

describe("closing and cancelling", () => {
  const run = (service: ContainerService, over: Partial<Parameters<ContainerService["run"]>[0]> = {}) =>
    service.run({ env: "node", folder: tempDir("co-ws-"), argv: ["npm", "test"], internet: false, signal: live(), ...over });
  it("doesn't start a command that was cancelled before it began", async () => {
    const { service, docker } = setup();
    await expect(run(service, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "aborted" });
    expect(docker.runs()).toEqual([]);
  });

  it("ends a running command by itself when the app closes", async () => {
    const { service, docker } = setup({ run: { output: "", exitCode: 0, hang: true } });
    const outcome = expect(run(service)).rejects.toMatchObject({ code: "aborted" });
    await vi.waitFor(() => expect(docker.runs()).toHaveLength(1), { timeout: 5_000 });
    await service.dispose();
    expect(docker.calls()).toContainEqual(["rm", "-f", valueOf(docker.runs()[0]!, "--name")]);
    await outcome;
  });

  it("stops a download when the app closes", async () => {
    const { service } = setup({ images: [], holdPull: true });
    service.download("node");
    await service.dispose();
    await vi.waitFor(async () => expect((await service.status()).images.node).not.toBe("downloading"), { timeout: 5_000 });
  });

  it("forgets the reason once a second try succeeds", async () => {
    const { service, docker } = setup({ images: [], pullFails: true });
    service.download("node");
    await vi.waitFor(async () => expect((await service.status()).downloadError).not.toBeNull(), { timeout: 5_000 });
    docker.set({ pullFails: false });
    service.download("node");
    await vi.waitFor(async () => expect((await service.status()).images.node).toBe("ready"), { timeout: 5_000 });
    expect((await service.status()).downloadError).toBeNull();
  });
});
