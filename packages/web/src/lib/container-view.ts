import { containerProblemText, type ContainerEnvironment, type ContainerProblem, type ContainerStatus, type Plan } from "@co/core";

/** Wording for folders that run their commands in a container (ADR-0034). */

export const ENVIRONMENT_NAME: Readonly<Record<ContainerEnvironment, string>> = { node: "Node", python: "Python" };

export interface CommandContainerView {
  readonly environment: ContainerEnvironment;
  readonly internet: boolean;
  readonly problem: ContainerProblem | null;
}

export const commandPlace = (container: CommandContainerView | undefined, internet: boolean): string =>
  container ? `in a container (${ENVIRONMENT_NAME[container.environment]}), ${internet ? "with internet" : "no internet"}` : "on this PC";

/** The arguments an approval card sends when the user changed the command or its internet choice. */
export const commandEditArgs = (argv: readonly string[], internet: boolean, container: CommandContainerView | undefined): Record<string, unknown> =>
  container ? { argv: [...argv], internet } : { argv: [...argv] };

/** Check commands normally run without a card, so the plan says where they run. */
export const planCommandsNote = (plan: Plan, container: ContainerEnvironment | undefined): string | null =>
  container && plan.subtasks.some((s) => s.tools.includes("shell") || s.check.kind === "command")
    ? `Commands and check commands run in a container (${ENVIRONMENT_NAME[container]}), with no internet unless you allow it on a card.`
    : null;

export function containerStateText(status: ContainerStatus | null, env: ContainerEnvironment): string {
  if (!status) return "Checking Docker…";
  if (status.problem) return containerProblemText(status.problem);
  const image = status.images[env];
  if (image === "ready") return "Ready.";
  if (image === "downloading") return `Downloading ${ENVIRONMENT_NAME[env]}…`;
  return status.downloadError ? `The download didn't finish: ${status.downloadError}` : `${ENVIRONMENT_NAME[env]} isn't downloaded yet.`;
}
