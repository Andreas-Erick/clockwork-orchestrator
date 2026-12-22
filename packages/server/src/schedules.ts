import { AppError, dueOccurrence, isTerminalTask, type Schedule, type ScheduleId, type Task } from "@co/core";
import type { DelegationService } from "./delegation.ts";
import type { Logger } from "./log.ts";
import type { ScheduleStore } from "./schedule-store.ts";
import type { TaskStore } from "./task-store.ts";

/** How often due schedules are looked for. A run starts within this long after its time. */
const TICK_MS = 30_000;

export interface ScheduleService {
  /** Starts every schedule that is due now. Exposed for tests; the service also calls it on a timer. */
  tick(): void;
  /** Starts a schedule's task now, outside its times ("Run now"). */
  runNow(id: ScheduleId): Task;
  dispose(): void;
}

/**
 * Starts scheduled tasks (ADR-0016) while the server runs. A schedule makes an ordinary delegated task. With
 * "start without asking" the plan runs as soon as it's drafted, but every change, send and web call still waits at
 * the Approval Gate, and a plan with a check command waits for the user as usual. Label changes and email drafts
 * don't stop the run: they are set aside for one review afterwards (ADR-0030).
 */
export function createScheduleService(deps: {
  schedules: ScheduleStore;
  tasks: TaskStore;
  delegation: DelegationService;
  log: Logger;
  now?: () => Date;
  /** Off in tests, which call tick() themselves. */
  timer?: boolean;
}): ScheduleService {
  const now = deps.now ?? (() => new Date());

  function start(s: Schedule): Task {
    const workspace = deps.tasks.getWorkspace(s.workspaceId);
    if (!workspace) throw new AppError("not_found", "The folder for this schedule was removed.");
    return deps.delegation.createTask({
      goal: s.goal,
      workspace,
      provider: s.provider,
      model: s.model,
      roles: s.roles ?? undefined,
      webResearch: s.webResearch,
      startWhenPlanned: s.startWithoutAsking,
      reviewLater: true,
    });
  }

  function previousStillGoing(s: Schedule): boolean {
    if (!s.lastTaskId) return false;
    const prev = deps.tasks.getTask(s.lastTaskId);
    return prev !== undefined && !isTerminalTask(prev.state);
  }

  function tick(): void {
    const at = now();
    for (const s of deps.schedules.list()) {
      const occ = dueOccurrence(s, at);
      if (!occ) continue;
      const occurrence = occ.toISOString();
      // One run at a time per schedule: a run still waiting for approvals isn't joined by a second copy.
      if (previousStillGoing(s)) {
        deps.schedules.markRun(s.id, occurrence, { skip: "The previous run hadn't finished." });
        deps.log.info("schedule_skipped", { scheduleId: s.id, reason: "previous_running" });
        continue;
      }
      try {
        const task = start(s);
        deps.schedules.markRun(s.id, occurrence, { taskId: task.id });
        deps.log.info("schedule_started", { scheduleId: s.id, taskId: task.id });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        deps.schedules.markRun(s.id, occurrence, { skip: message });
        deps.log.warn("schedule_start_failed", { scheduleId: s.id, err });
      }
    }
  }

  const timer = deps.timer === false ? null : setInterval(tick, TICK_MS);
  timer?.unref();
  // Catch up on a run missed while the app was closed (within CATCH_UP_HOURS), shortly after start.
  const first = deps.timer === false ? null : setTimeout(tick, 2_000);
  first?.unref();

  return {
    tick,
    runNow(id) {
      const s = deps.schedules.get(id);
      if (!s) throw new AppError("not_found", "That schedule doesn't exist.");
      if (previousStillGoing(s)) throw new AppError("conflict", "The previous run of this schedule hasn't finished yet.");
      const task = start(s);
      deps.schedules.markRun(s.id, now().toISOString(), { taskId: task.id, byHand: true });
      return task;
    },
    dispose() {
      if (timer) clearInterval(timer);
      if (first) clearTimeout(first);
    },
  };
}
