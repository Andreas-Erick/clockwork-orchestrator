import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { AppError, type ContainerEnvironment, type ContainerProblem, type ContainerStatus } from "@co/core";
import type { Logger } from "./log.ts";
import { SHELL_TIMEOUT_MS, scrubbedEnv, truncate, type CommandResult } from "./tools.ts";

/**
 * Runs one command in a throwaway container (ADR-0034). This is the only code that talks to Docker, through its
 * command-line program. Nothing here ever runs the user's command on the PC, and nothing but `download` fetches an image.
 */

export const CONTAINER_IMAGES: Readonly<Record<ContainerEnvironment, string>> = {
  node: "node:24-bookworm-slim",
  python: "python:3-slim-bookworm",
};

const OWNER_LABEL = "clockwork.owner";
const STATUS_TIMEOUT_MS = 10_000;
/** `docker run` exits with this when Docker itself failed, before the command started. */
const DOCKER_FAILED = 125;
const MAX_COLLECTED_CHARS = 16_000;

/** How `docker` is started; tests point it at a stand-in program. */
export interface DockerProgram {
  readonly command: string;
  readonly prefix: readonly string[];
}

export interface ContainerRun {
  readonly env: ContainerEnvironment;
  readonly folder: string;
  readonly argv: readonly string[];
  readonly internet: boolean;
  readonly signal: AbortSignal;
  readonly timeoutMs?: number;
}

export interface ContainerService {
  status(): Promise<ContainerStatus>;
  problem(env: ContainerEnvironment): Promise<ContainerProblem | null>;
  /** Fetches the image in the background. Does nothing while it is already downloading. */
  download(env: ContainerEnvironment): void;
  run(input: ContainerRun): Promise<CommandResult>;
  dispose(): void;
}

/** `--mount` is parsed as CSV, so a comma or quote in a folder name has to be quoted. */
const mountField = (text: string) => (/[",]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
const mount = (source: string, target: string, ...rest: string[]) => ["type=bind", mountField(`source=${source}`), `target=${target}`, ...rest].join(",");

export function containerArgs(input: {
  name: string;
  owner: string;
  env: ContainerEnvironment;
  folder: string;
  argv: readonly string[];
  internet: boolean;
  hasGit: boolean;
  user: string | null;
}): string[] {
  return [
    "run", "--rm", "--init",
    "--name", input.name,
    "--label", `${OWNER_LABEL}=${input.owner}`,
    "--pull", "never",
    ...(input.internet ? [] : ["--network", "none"]),
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--memory", "4g",
    "--pids-limit", "512",
    ...(input.user ? ["--user", input.user] : []),
    // The container is removed after the command, so pip installs into the folder instead.
    "--env", "HOME=/tmp",
    "--env", "PIP_USER=1",
    "--env", "PYTHONUSERBASE=/work/.container-python",
    "--mount", mount(input.folder, "/work"),
    // A changed git hook would later run on the PC, outside the container.
    ...(input.hasGit ? ["--mount", mount(path.join(input.folder, ".git"), "/work/.git", "readonly")] : []),
    "--workdir", "/work",
    CONTAINER_IMAGES[input.env],
    ...input.argv,
  ];
}

interface Finished {
  readonly code: number | null;
  readonly stdout: string;
  /** Both streams, in the order they arrived. */
  readonly output: string;
}

export function createContainerService(deps: { docker?: DockerProgram; owner: string; log: Logger }): ContainerService {
  const docker = deps.docker ?? { command: "docker", prefix: [] };
  const downloads = new Map<ContainerEnvironment, ChildProcess>();
  let downloadError: string | null = null;
  let cleared: Promise<void> | null = null;

  function start(args: readonly string[], timeout?: number): { child: ChildProcess; finished: Promise<Finished> } {
    const child = spawn(docker.command, [...docker.prefix, ...args], {
      shell: false,
      windowsHide: true,
      env: scrubbedEnv(process.env),
      stdio: ["ignore", "pipe", "pipe"],
      ...(timeout === undefined ? {} : { timeout }),
    });
    const finished = new Promise<Finished>((resolve, reject) => {
      let stdout = "";
      let output = "";
      child.stdout!.setEncoding("utf8").on("data", (t: string) => {
        if (stdout.length < MAX_COLLECTED_CHARS) stdout += t;
        if (output.length < MAX_COLLECTED_CHARS) output += t;
      });
      child.stderr!.setEncoding("utf8").on("data", (t: string) => {
        if (output.length < MAX_COLLECTED_CHARS) output += t;
      });
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, output }));
    });
    return { child, finished };
  }
  const ask = (...args: string[]) => start(args, STATUS_TIMEOUT_MS).finished;

  async function engineProblem(): Promise<ContainerStatus["problem"]> {
    try {
      const context = await ask("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
      const host = context.stdout.trim();
      if (context.code === 0 && host && !/^(npipe|unix):\/\//.test(host)) return "other_computer";
      const info = await ask("info", "--format", "{{.OSType}}");
      const os = info.stdout.trim();
      if (info.code !== 0) return "not_running";
      return os === "linux" ? null : os === "windows" ? "windows_containers" : "not_running";
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return "not_installed";
      deps.log.warn("docker_status_failed", { err });
      return "not_running";
    }
  }

  const hasImage = async (env: ContainerEnvironment) => (await ask("image", "inspect", "--format", "{{.Id}}", CONTAINER_IMAGES[env])).code === 0;

  /** Containers this app left behind when it was closed in the middle of a command. */
  async function clearLeftovers(): Promise<void> {
    try {
      const found = await ask("ps", "-aq", "--filter", `label=${OWNER_LABEL}=${deps.owner}`);
      const ids = found.stdout.split(/\s+/).filter(Boolean);
      if (found.code === 0 && ids.length > 0) await ask("rm", "-f", ...ids);
    } catch (err) {
      deps.log.warn("container_cleanup_failed", { err });
    }
  }

  return {
    async status() {
      const problem = await engineProblem();
      const imageState = async (env: ContainerEnvironment) =>
        downloads.has(env) ? ("downloading" as const) : problem === null && (await hasImage(env)) ? ("ready" as const) : ("missing" as const);
      const [node, python] = await Promise.all([imageState("node"), imageState("python")]);
      return { problem, images: { node, python }, downloadError };
    },

    async problem(env) {
      return (await engineProblem()) ?? ((await hasImage(env)) ? null : "image_missing");
    },

    download(env) {
      if (downloads.has(env)) return;
      downloadError = null;
      const { child, finished } = start(["pull", CONTAINER_IMAGES[env]]);
      downloads.set(env, child);
      finished
        .then((r) => {
          if (r.code !== 0) downloadError = truncate(r.output.trim() || "The download stopped.", 500);
        })
        .catch((err: unknown) => {
          downloadError = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          downloads.delete(env);
          if (downloadError) deps.log.warn("container_download_failed", { env, reason: downloadError });
        });
    },

    async run(input) {
      if (input.argv.length === 0) throw new AppError("validation_failed", "Empty command.");
      await (cleared ??= clearLeftovers());
      if (input.signal.aborted) throw new AppError("aborted", "Command cancelled.");
      const name = `clockwork-${randomUUID()}`;
      const user = process.platform === "linux" ? `${process.getuid!()}:${process.getgid!()}` : null;
      const { child, finished } = start(
        containerArgs({ name, owner: deps.owner, env: input.env, folder: input.folder, argv: input.argv, internet: input.internet, hasGit: existsSync(path.join(input.folder, ".git")), user }),
      );
      const deadline = AbortSignal.timeout(input.timeoutMs ?? SHELL_TIMEOUT_MS);
      const stop = AbortSignal.any([input.signal, deadline]);
      // Ending the docker program doesn't end the container, so it is removed by name as well.
      const onStop = () => void child.kill();
      stop.addEventListener("abort", onStop, { once: true });
      let result: Finished;
      try {
        result = await finished;
      } catch (err) {
        throw new AppError("engine_error", `Couldn't start Docker: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
      } finally {
        stop.removeEventListener("abort", onStop);
      }
      if (stop.aborted) {
        await ask("rm", "-f", name).catch((err: unknown) => deps.log.warn("container_remove_failed", { name, err }));
        if (input.signal.aborted) throw new AppError("aborted", "Command cancelled.");
        return { exitCode: null, killedBy: "SIGTERM", output: truncate(result.output) };
      }
      if (result.code === DOCKER_FAILED) throw new AppError("engine_error", `Docker couldn't run the command: ${truncate(result.output.trim(), 1_000)}`);
      return { exitCode: result.code, killedBy: null, output: truncate(result.output) };
    },

    dispose() {
      for (const child of downloads.values()) child.kill();
    },
  };
}
