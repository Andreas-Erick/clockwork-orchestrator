import { z } from "zod";

/** What a folder's commands run in, when they run in a container (ADR-0034). */
export const ContainerEnvironment = z.enum(["node", "python"]);
export type ContainerEnvironment = z.infer<typeof ContainerEnvironment>;

/** Why a command can't run in a container right now. */
export const ContainerProblem = z.enum(["not_installed", "not_running", "windows_containers", "other_computer", "image_missing"]);
export type ContainerProblem = z.infer<typeof ContainerProblem>;

export const ContainerStatus = z.strictObject({
  problem: ContainerProblem.exclude(["image_missing"]).nullable(),
  images: z.record(ContainerEnvironment, z.enum(["missing", "downloading", "ready"])),
  /** Why the last download failed. */
  downloadError: z.string().nullable(),
});
export type ContainerStatus = z.infer<typeof ContainerStatus>;

const PROBLEM_TEXT: Readonly<Record<ContainerProblem, string>> = {
  not_installed: "Docker isn't installed on this PC. Install Docker Desktop to run commands in a container.",
  not_running: "Docker isn't running. Start Docker Desktop and wait until it's ready.",
  windows_containers: "Docker is set to Windows containers. Switch it to Linux containers from its tray menu.",
  other_computer: "Docker is connected to another computer, which can't see this folder. Switch it back to this PC.",
  image_missing: "The container's image isn't downloaded yet. Download it in Project folders.",
};

export const containerProblemText = (problem: ContainerProblem): string => PROBLEM_TEXT[problem];
