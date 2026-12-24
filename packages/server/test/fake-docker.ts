/**
 * A program standing in for `docker` in tests: `node fake-docker.ts <state folder> <docker arguments…>`.
 * It answers from state.json, which a test can change between calls, and appends every call to calls.jsonl.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DockerProgram } from "../src/containers.ts";

export interface FakeDockerState {
  running: boolean;
  osType: string;
  host: string;
  /** Images already on the computer. */
  images: string[];
  pullFails: boolean;
  /** A download that doesn't finish until a test sets this to false. */
  holdPull: boolean;
  /** `docker info` doesn't answer until a test sets this to false. */
  holdInfo: boolean;
  /** What `docker run` does. On Linux the real one passes SIGTERM on and waits, so a command can ignore it. */
  run: { output: string; exitCode: number; hang?: boolean; ignoreSigterm?: boolean };
  /** Containers left by an earlier run, by owner label. */
  leftovers: { id: string; owner: string }[];
}

const READY: FakeDockerState = {
  running: true,
  osType: "linux",
  host: "npipe:////./pipe/dockerDesktopLinuxEngine",
  images: ["node:24-bookworm-slim", "python:3-slim-bookworm"],
  pullFails: false,
  holdPull: false,
  holdInfo: false,
  run: { output: "ran in the container", exitCode: 0 },
  leftovers: [],
};

export interface FakeDocker {
  readonly program: DockerProgram;
  set(patch: Partial<FakeDockerState>): void;
  calls(): string[][];
  /** Only the `docker run` calls. */
  runs(): string[][];
}

export function fakeDocker(dir: string, initial: Partial<FakeDockerState> = {}): FakeDocker {
  const stateFile = path.join(dir, "state.json");
  const callsFile = path.join(dir, "calls.jsonl");
  let state = { ...READY, ...initial };
  const save = () => writeFileSync(stateFile, JSON.stringify(state));
  save();
  const calls = () =>
    existsSync(callsFile)
      ? readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[])
      : [];
  return {
    program: { command: process.execPath, prefix: [import.meta.filename, dir] },
    set(patch) {
      state = { ...(JSON.parse(readFileSync(stateFile, "utf8")) as FakeDockerState), ...patch };
      save();
    },
    calls,
    runs: () => calls().filter((c) => c[0] === "run"),
  };
}

function main(dir: string, args: string[]): void {
  const stateFile = path.join(dir, "state.json");
  const state = JSON.parse(readFileSync(stateFile, "utf8")) as FakeDockerState;
  appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify(args) + "\n");
  const fail = (message: string, code = 1): never => {
    process.stderr.write(message + "\n");
    process.exit(code);
  };
  const [verb] = args;
  if (verb === "context") return void process.stdout.write(state.host + "\n");
  if (!state.running) fail("failed to connect to the docker API", verb === "run" ? 125 : 1);
  /** Goes on once the test has set `hold` to false. */
  const whenReleased = (hold: "holdPull" | "holdInfo", then: (now: FakeDockerState) => void): void => {
    let now: FakeDockerState | null = null;
    try {
      now = JSON.parse(readFileSync(stateFile, "utf8")) as FakeDockerState;
    } catch {
      // The test is writing the file at this moment.
    }
    if (now && !now[hold]) return then(now);
    setTimeout(() => whenReleased(hold, then), 25);
  };
  if (verb === "info") return whenReleased("holdInfo", (now) => void process.stdout.write(now.osType + "\n"));
  if (verb === "image") return state.images.includes(args.at(-1)!) ? void process.stdout.write("sha256:1\n") : fail("No such image");
  if (verb === "pull") {
    if (state.pullFails) fail("no space left on device");
    return whenReleased("holdPull", (now) => writeFileSync(stateFile, JSON.stringify({ ...now, images: [...now.images, args.at(-1)!] })));
  }
  if (verb === "ps") {
    const label = args.find((a) => a.startsWith("label=clockwork.owner="));
    const mine = state.leftovers.filter((l) => label === `label=clockwork.owner=${l.owner}`);
    return void process.stdout.write(mine.map((l) => l.id + "\n").join(""));
  }
  if (verb === "rm") return;
  if (verb === "run") {
    if (state.run.ignoreSigterm) process.on("SIGTERM", () => undefined);
    process.stdout.write(state.run.output);
    if (state.run.hang) return void setInterval(() => undefined, 1_000);
    process.exitCode = state.run.exitCode;
    return;
  }
  fail(`fake docker: unexpected ${args.join(" ")}`);
}

if (process.argv[1] === import.meta.filename) main(process.argv[2]!, process.argv.slice(3));
