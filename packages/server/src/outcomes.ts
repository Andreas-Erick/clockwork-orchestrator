import type { DatabaseSync } from "node:sqlite";
import { OUTCOME_WEEKS, OutcomesReply, type OutcomeWeek } from "@co/core";

/** Within this long after its time, a scheduled run counts as started on time. */
const ON_TIME_MS = 2 * 60_000;

type Row = Record<string, unknown>;

/** The last four weeks, counted from the tables the app keeps anyway. */
export function readOutcomes(db: DatabaseSync, now: Date): OutcomesReply {
  const rows = (sql: string, ...p: string[]) => db.prepare(sql).all(...p) as Row[];
  // Whole local days, so a week doesn't change meaning with the time of day it is read at.
  const day = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - back);

  const weeks: OutcomeWeek[] = Array.from({ length: OUTCOME_WEEKS }, (_, i) => {
    const from = day((i + 1) * 7).toISOString();
    const to = day(i * 7).toISOString();
    const n = (sql: string) => Number(rows(`SELECT COUNT(*) AS n FROM ${sql}`, from, to)[0]?.["n"] ?? 0);
    const decided = (tool: string, what: string) => n(`tool_calls WHERE decided_at >= ? AND decided_at < ? AND name = '${tool}' AND ${what}`);
    const kept = "status = 'done' AND edited_by_user = 0";
    const edited = "status = 'done' AND edited_by_user = 1";
    // A gate closed because its run was cancelled is not the user's judgement of the text.
    const refused = "status = 'denied' AND COALESCE(deny_reason, '') <> 'The run was cancelled before you decided.'";
    const ended = (state: string) => n(`tasks WHERE updated_at >= ? AND updated_at < ? AND state = '${state}'`);
    const starts = rows("SELECT occurrence, handled_at, skip FROM schedule_runs WHERE by_hand = 0 AND handled_at >= ? AND handled_at < ?", from, to);
    const started = starts.filter((r) => r["skip"] === null);
    const onTime = started.filter((r) => Date.parse(String(r["handled_at"])) - Date.parse(String(r["occurrence"])) <= ON_TIME_MS).length;
    return {
      from,
      tasksFinished: ended("done"),
      tasksFailed: ended("failed"),
      tasksStopped: ended("cancelled"),
      startedOnTime: onTime,
      startedLate: started.length - onTime,
      skipped: starts.length - started.length,
      draftsKept: decided("gmail_draft", kept),
      draftsEdited: decided("gmail_draft", edited),
      draftsRefused: decided("gmail_draft", refused),
      labelsKept: decided("gmail_label", kept),
      labelsEdited: decided("gmail_label", edited),
      labelsRefused: decided("gmail_label", refused),
      chats: n("conversations WHERE created_at >= ? AND created_at < ?"),
    };
  });

  // Decisions made before the result was opened (from a gate while it ran) aren't part of a review.
  const minutes = rows(
    `SELECT t.opened_at AS opened, MAX(c.decided_at) AS last FROM tasks t JOIN tool_calls c ON c.task_id = t.id
     WHERE t.review_later = 1 AND t.opened_at >= ? AND c.decided_at >= t.opened_at GROUP BY t.id`,
    day(OUTCOME_WEEKS * 7).toISOString(),
  )
    .map((r) => (Date.parse(String(r["last"])) - Date.parse(String(r["opened"]))) / 60_000)
    .sort((a, b) => a - b);
  const mid = Math.floor(minutes.length / 2);
  const median = minutes.length === 0 ? null : minutes.length % 2 ? minutes[mid]! : (minutes[mid - 1]! + minutes[mid]!) / 2;
  return OutcomesReply.parse({ weeks, reviewMinutes: median === null ? null : Math.round(median * 10) / 10, reviewedRuns: minutes.length });
}
