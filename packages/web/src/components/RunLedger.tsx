import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  MAX_SUBTASKS,
  MAX_TOOL_ITERATIONS,
  SUBTASK_TOKEN_BUDGET,
  assertNever,
  assessPlanRisk,
  containerProblemText,
  describeLabelChange,
  searchesWithoutAskingBlocker,
  isTerminalTask,
  outsideContentBefore,
  type AcceptanceCheck,
  type DecideToolCallBody,
  type OutsideContent,
  type Plan,
  type TaskState,
  type TaskView,
  type ToolCallRecord,
} from "@co/core";
import { ApiError, api, subscribeTask } from "../api/client.ts";
import { useArmed, useNow } from "../lib/hooks.ts";
import { modKey } from "../lib/format.ts";
import { usualTitle } from "../lib/triage-view.ts";
import { draftEditProblem, labelEditProblem, recipientsOf, splitList, webEditProblem } from "../lib/gate-edit.ts";
import { commandEditArgs, commandPlace, planCommandsNote } from "../lib/container-view.ts";
import { gateShortcut } from "../lib/gate-keys.ts";
import { outsideSummary } from "../lib/outside-view.ts";
import { STEP_VIEW, confidenceLabel, dependencyNote, rolesSummary } from "../lib/gear-train.ts";

function taskLabel(state: TaskState): string {
  switch (state) {
    case "draft":
      return "Starting";
    case "planning":
      return "Planning";
    case "awaiting_plan_approval":
      return "Review the plan";
    case "running":
      return "Running";
    case "awaiting_tool_approval":
      return "Needs your approval";
    case "verifying":
      return "Checking";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return assertNever(state);
  }
}

function checkLabel(check: AcceptanceCheck): string {
  switch (check.kind) {
    case "none":
      return "no automatic check";
    case "file_exists":
      return `check: ${check.path} exists`;
    case "file_contains":
      return `check: ${check.path} contains "${check.needle}"`;
    case "json_valid":
      return `check: ${check.path} is valid JSON`;
    case "command":
      return `check: \`${check.argv.join(" ")}\` exits 0`;
    default:
      return assertNever(check);
  }
}

/** Plain-language names for built-in tools; unknown (e.g. MCP) tools keep their raw name. */
const TOOL_PLAIN: Readonly<Record<string, string>> = {
  fs_list: "list files",
  fs_search: "search files",
  fs_read: "read files",
  fs_write: "write files",
  fs_edit: "edit files",
  shell: "run commands",
  gmail_search: "search your mail",
  gmail_read: "read emails",
  gmail_label: "label or archive emails",
  gmail_draft: "save reply drafts",
  folder_search: "look up passages in your folder",
  web_search: "search online",
  web_read: "open web pages",
};

function plainToolList(tools: readonly string[]): string {
  return [...new Set(tools.map((t) => TOOL_PLAIN[t] ?? t))].join(", ");
}

function elapsed(fromIso: string | null, toIso: string | null, now: number): string {
  if (!fromIso) return "";
  const ms = (toIso ? Date.parse(toIso) : now) - Date.parse(fromIso);
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function PlanReview({ view, onError }: { view: TaskView; onError: (m: string) => void }) {
  const initial = view.task.plan;
  const [plan, setPlan] = useState<Plan | null>(initial);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState(false);
  const [batchSearches, setBatchSearches] = useState(false);
  useEffect(() => {
    if (!dirty) setPlan(view.task.plan);
  }, [view.task.plan, dirty]);
  if (!plan) return null;
  const risk = assessPlanRisk(plan);
  const commandsNote = planCommandsNote(plan, view.container);
  const usesSearch = plan.subtasks.some((s) => s.tools.includes("web_search"));
  const searchBlocker = view.task.webResearch && usesSearch ? searchesWithoutAskingBlocker(plan, { webResearch: true, sensitive: false }) : "n/a";

  const update = (next: Plan) => {
    setPlan(next);
    setDirty(true);
  };
  const move = (i: number, delta: number) => {
    const j = i + delta;
    if (j < 0 || j >= plan.subtasks.length) return;
    const steps = [...plan.subtasks];
    [steps[i], steps[j]] = [steps[j]!, steps[i]!];
    update({ ...plan, subtasks: steps });
  };
  const run = async () => {
    if (pending) return;
    setPending(true);
    try {
      if (dirty) await api.editPlan(view.task.id, plan);
      await api.approvePlan(view.task.id, batchSearches && searchBlocker === null ? { searchesWithoutAsking: true } : undefined);
      setDirty(false);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't start the run.");
    } finally {
      setPending(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      void run();
    }
  };

  return (
    <div className="plan" onKeyDown={onKeyDown}>
      {plan.reasoning ? (
        <details className="thinking">
          <summary>Why this plan</summary>
          <div className="thinking__body">{plan.reasoning}</div>
        </details>
      ) : null}
      {view.instinctsApplied?.length ? (
        <div className="receipt-badges">
          <span className="pill pill--accent" title={view.instinctsApplied.join(" | ")}>
            Using {view.instinctsApplied.length} of your saved rules
          </span>
        </div>
      ) : null}
      {risk.trifecta ? (
        <div className="receipt-badges" role="note">
          <span
            className="pill pill--warn pill--wrap"
            title={`Reads: ${risk.ingestTools.map((t) => TOOL_PLAIN[t] ?? t).join(", ")}. Can send out: ${risk.egressTools.map((t) => TOOL_PLAIN[t] ?? t).join(", ")}. Text inside a file, email or web page could try to steer a later step.`}
          >
            ⚠ This task reads outside text and can send things out. Look at each request before you approve it.
          </span>
        </div>
      ) : null}
      {commandsNote ? <p className="gate__path">{commandsNote}</p> : null}
      <ol className="plan__steps">
        {plan.subtasks.map((s, i) => (
          <li key={i} className="plan__step">
            <span className="plan__num num">{i + 1}</span>
            <div className="plan__body">
              <label className="sr-only" htmlFor={`step-${i}`}>
                Step {i + 1} goal
              </label>
              <textarea
                id={`step-${i}`}
                rows={2}
                value={s.goal}
                onChange={(e) => update({ ...plan, subtasks: plan.subtasks.map((x, k) => (k === i ? { ...x, goal: e.target.value } : x)) })}
                onKeyDown={(e) => {
                  if (e.altKey && e.key === "ArrowUp") (e.preventDefault(), move(i, -1));
                  if (e.altKey && e.key === "ArrowDown") (e.preventDefault(), move(i, 1));
                }}
              />
              <div className="plan__meta" title={`Tools: ${s.tools.length ? s.tools.join(", ") : "none"} · ${checkLabel(s.check)}`}>
                <span>{s.tools.length ? `Will use: ${plainToolList(s.tools)}` : "No tools needed"}</span>
                {s.check.kind !== "none" ? <span>· checked automatically when done</span> : null}
              </div>
            </div>
            <div className="plan__actions">
              <button type="button" className="btn btn--quiet icon-btn" aria-label={`Move step ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" className="btn btn--quiet icon-btn" aria-label={`Move step ${i + 1} down`} disabled={i === plan.subtasks.length - 1} onClick={() => move(i, 1)}>
                ↓
              </button>
              <button
                type="button"
                className="btn btn--quiet icon-btn"
                aria-label={`Remove step ${i + 1}`}
                disabled={plan.subtasks.length === 1}
                onClick={() => update({ ...plan, subtasks: plan.subtasks.filter((_, k) => k !== i) })}
              >
                ✕
              </button>
            </div>
          </li>
        ))}
      </ol>
      {usesSearch && searchBlocker === null ? (
        <label className="toggle toggle--block" title="Every search still appears in this run as it happens. Opening a web page still asks each time.">
          <input type="checkbox" checked={batchSearches} onChange={(e) => setBatchSearches(e.target.checked)} />
          Approve this plan's web searches together (opening pages still asks)
        </label>
      ) : usesSearch && searchBlocker !== "n/a" ? (
        <p className="ledger__hint">Each web search will ask you: {searchBlocker}</p>
      ) : null}
      <p className="ledger__hint">
        Edit steps before running. Every file change, email change and online request still asks for your approval. Up to {MAX_SUBTASKS} steps.
      </p>
      <button type="button" className="btn btn--primary" disabled={pending || plan.subtasks.some((s) => s.goal.trim().length < 3)} onClick={() => void run()}>
        {pending ? "Starting…" : "Run plan"} <kbd>{modKey}</kbd>
        <kbd>Enter</kbd>
      </button>
    </div>
  );
}

const draftLines = (body: string) => body.split("\n").length;

/** Draft recipients, each marked when it wasn't on the email being answered (SEC-02). */
function RecipientList({ addresses, flagged, replying }: { addresses: readonly string[]; flagged: readonly string[]; replying: boolean }) {
  const isNew = new Set(flagged.map((a) => a.toLowerCase()));
  return (
    <>
      {addresses.map((a, i) => (
        <span key={a}>
          {i > 0 ? ", " : null}
          <code>{a}</code>
          {replying && isNew.has(a.toLowerCase()) ? (
            <>
              {" "}
              <span className="pill pill--warn">not in this conversation</span>
            </>
          ) : null}
        </span>
      ))}
    </>
  );
}

/** Plain words for the system labels whose removal has a familiar meaning in Gmail. */
const describeRemovedLabel = (name: string) => (name === "INBOX" ? "INBOX (archive)" : name === "UNREAD" ? "UNREAD (mark as read)" : name);

const COMMAND_PARSE_ERROR = 'That edit couldn\'t be read. Keep each part in quotes, e.g. ["npm", "test"]. Your text is still here.';
const EDIT_PARSE_ERROR = "That change couldn't be used. Your text is still here; press Back to start over.";
const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const RULE_PLACEHOLDER = "Optional: remember this as a rule for future tasks";

export function OutsideNote({ content }: { readonly content: OutsideContent }) {
  const { headline, items } = outsideSummary(content);
  return (
    <div className="gate__outside" role="note">
      <p>⚠ {headline}</p>
      {items.length ? (
        <details>
          <summary>What it read</summary>
          <ul>
            {items.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function ApprovalGate({
  call,
  onError,
  outside = null,
  onSettled,
}: {
  call: ToolCallRecord;
  onError: (m: string) => void;
  /** Text other people wrote that the run read before this action (emails, pages, MCP output). */
  outside?: OutsideContent | null;
  /** Called after the server answered, whether or not it could carry the decision out. */
  onSettled?: (() => void) | undefined;
}) {
  const [pending, setPending] = useState(false);
  const [mode, setMode] = useState<"review" | "edit" | "deny">("review");
  const [reason, setReason] = useState("");
  const [rememberRule, setRememberRule] = useState(false);
  const [rememberLabels, setRememberLabels] = useState(false);
  const p = call.preview;
  const container = p.kind === "command" ? p.container : undefined;
  const [internet, setInternet] = useState(container?.internet ?? false);
  const initialEditText =
    p.kind === "write"
      ? (p.proposedContent ?? String(call.args["content"] ?? ""))
      : p.kind === "command"
        ? JSON.stringify(p.argv)
        : p.kind === "mcp"
          ? p.argsJson
          : p.kind === "email_draft"
            ? p.body
            : p.kind === "web"
              ? (p.action === "search" ? p.query : p.url) ?? ""
              : JSON.stringify(call.args, null, 2);
  const [editedText, setEditedText] = useState(initialEditText);
  // Plain forms for the email and web cards, instead of raw arguments.
  const [toText, setToText] = useState(listOf(call.args["to"]).join(", "));
  const [ccText, setCcText] = useState(listOf(call.args["cc"]).join(", "));
  const [keepIds, setKeepIds] = useState<ReadonlySet<string>>(() => new Set(listOf(call.args["ids"])));
  const [addText, setAddText] = useState(listOf(call.args["add"]).join(", "));
  const [removeText, setRemoveText] = useState(listOf(call.args["remove"]).join(", "));
  const canEdit = p.kind !== "email_read";
  const dropRecipient = (address: string) => {
    const keep = (text: string) => recipientsOf(text).filter((x) => x.toLowerCase() !== address.toLowerCase()).join(", ");
    setToText(keep);
    setCcText(keep);
  };
  const [instinctText, setInstinctText] = useState("");
  // Deliberately NOT auto-focused: a gate appearing mid-typing must not let a stray "A" approve a write.
  // The A/E/D shortcuts work once the user clicks into the card or tabs to one of its buttons.

  const decide = async (d: DecideToolCallBody) => {
    if (pending) return;
    setPending(true);
    try {
      await api.decide(call.id, d);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "Couldn't send your decision.");
      setPending(false);
    }
    onSettled?.();
  };

  // Ticking or clearing the internet box changes what was proposed, so it is sent as an edit of the same command.
  const approve = () =>
    p.kind === "command" && container && internet !== container.internet
      ? void decide({ decision: "edit", args: commandEditArgs(p.argv, internet, container) })
      : void decide({ decision: "approve", ...(p.kind === "email_labels" && p.usual && rememberLabels ? { rememberLabels: true } : {}) });

  const submitEdit = () => {
    try {
      let nextArgs: Record<string, unknown>;
      if (p.kind === "write") {
        nextArgs = { path: String(call.args["path"] ?? p.path), content: editedText };
      } else if (p.kind === "command") {
        const parsedArgv = JSON.parse(editedText) as unknown;
        if (!Array.isArray(parsedArgv) || !parsedArgv.every((x) => typeof x === "string")) {
          onError(COMMAND_PARSE_ERROR);
          return;
        }
        nextArgs = commandEditArgs(parsedArgv, internet, container);
      } else if (p.kind === "email_draft") {
        const to = recipientsOf(toText);
        const cc = recipientsOf(ccText);
        const problem = draftEditProblem(to, cc);
        if (problem) return onError(problem);
        nextArgs = { ...call.args, body: editedText, to, cc };
      } else if (p.kind === "web") {
        const problem = webEditProblem(p.action, editedText);
        if (problem) return onError(problem);
        nextArgs = p.action === "search" ? { ...call.args, query: editedText.trim() } : { url: editedText.trim() };
      } else if (p.kind === "email_labels") {
        const add = splitList(addText);
        const remove = splitList(removeText);
        const problem = labelEditProblem(keepIds.size, add, remove);
        if (problem) return onError(problem);
        nextArgs = { ...call.args, ids: [...keepIds], add, remove };
      } else {
        nextArgs = JSON.parse(editedText) as Record<string, unknown>;
      }
      const instinct = instinctText.trim();
      void decide({
        decision: "edit",
        args: nextArgs,
        ...(instinct.length >= 3 ? { saveInstinct: instinct } : {}),
      });
    } catch {
      // editedText is untouched and mode stays "edit", so the user's text remains in the box.
      onError(p.kind === "command" ? COMMAND_PARSE_ERROR : EDIT_PARSE_ERROR);
    }
  };

  const submitDeny = () => {
    const trimmed = reason.trim();
    void decide({
      decision: "deny",
      ...(trimmed ? { reason: trimmed } : {}),
      ...(rememberRule && trimmed.length >= 3 ? { saveInstinct: trimmed } : {}),
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const target = e.target instanceof HTMLElement ? e.target : null;
    const action = gateShortcut({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
      targetTag: target?.tagName ?? "",
      targetEditable: target?.isContentEditable ?? false,
    });
    if (action === "approve") (e.preventDefault(), approve());
    if (action === "edit" && canEdit) (e.preventDefault(), setMode("edit"));
    if (action === "deny") (e.preventDefault(), setMode("deny"));
  };
  const title =
    p.kind === "write"
      ? `${p.isNew ? "Create" : "Change"} file`
      : p.kind === "command"
        ? "Run command"
        : p.kind === "mcp"
          ? `Use tool "${p.tool}" from ${p.server}`
          : p.kind === "web"
            ? p.action === "search"
              ? "Search the web"
              : "Read a web page"
          : p.kind === "email_read"
            ? p.query !== null
              ? "Search your mail"
              : "Read an email"
          : p.kind === "email_draft"
            ? p.inReplyTo
              ? "Save a reply draft"
              : "Save an email draft"
            : p.kind === "email_labels"
              ? `Change labels on ${p.messages.length} email${p.messages.length === 1 ? "" : "s"}`
              : call.name;

  return (
    <section className="gate" role="group" aria-label={`Approval needed: ${title}`} tabIndex={-1} onKeyDown={onKeyDown}>
      <h3 className="gate__title" title={p.kind === "mcp" ? `MCP ${p.server} · ${p.tool}` : undefined}>
        ⚑ {title}
      </h3>
      {outside ? <OutsideNote content={outside} /> : null}
      {p.kind === "write" ? (
        <>
          <p className="gate__path">
            <code>{p.path}</code> <span className="num">· +{p.added} −{p.removed}</span>
          </p>
          {mode === "edit" ? (
            <div className="field">
              <label htmlFor={`edit-${call.id}`}>Edit file content before writing</label>
              <textarea
                id={`edit-${call.id}`}
                className="gate__editor"
                rows={10}
                value={editedText}
                onChange={(e) => setEditedText(e.target.value)}
              />
              <input
                placeholder={RULE_PLACEHOLDER}
                aria-label={RULE_PLACEHOLDER}
                value={instinctText}
                onChange={(e) => setInstinctText(e.target.value)}
              />
            </div>
          ) : (
            <pre className="gate__diff" aria-label={`Proposed changes: ${p.added} lines added, ${p.removed} removed`}>
              {p.diff.split("\n").map((line, i) => (
                <span key={i} className={line.startsWith("+ ") ? "diff-add" : line.startsWith("- ") ? "diff-del" : undefined}>
                  {line}
                  {"\n"}
                </span>
              ))}
            </pre>
          )}
        </>
      ) : p.kind === "command" ? (
        <>
          {mode === "edit" ? (
            <div className="field">
              <label htmlFor={`edit-cmd-${call.id}`} title="A JSON array of strings (argv)">
                Edit the command
              </label>
              <textarea
                id={`edit-cmd-${call.id}`}
                className="gate__editor"
                rows={3}
                value={editedText}
                onChange={(e) => setEditedText(e.target.value)}
              />
              <input
                placeholder={RULE_PLACEHOLDER}
                aria-label={RULE_PLACEHOLDER}
                value={instinctText}
                onChange={(e) => setInstinctText(e.target.value)}
              />
            </div>
          ) : (
            <pre className="gate__diff">{p.argv.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(" ")}</pre>
          )}
          <p className="gate__path">
            <strong>{commandPlace(container, internet)}</strong> · in <code>{p.cwd}</code> · stops after <span className="num">{p.timeoutMs / 1000}</span> s · no secrets in its environment
          </p>
          {container ? (
            <label className="toggle toggle--block">
              <input type="checkbox" checked={internet} onChange={(e) => setInternet(e.target.checked)} />
              Allow internet for this command
            </label>
          ) : null}
          {container?.problem ? (
            <p className="gate__path" role="note">
              <span className="pill pill--warn">Waiting for Docker</span> {containerProblemText(container.problem)} Then choose Approve.
            </p>
          ) : null}
        </>
      ) : p.kind === "mcp" ? (
        mode === "edit" ? (
          <textarea className="gate__editor" rows={6} value={editedText} onChange={(e) => setEditedText(e.target.value)} />
        ) : (
          <pre className="gate__diff">{p.argsJson}</pre>
        )
      ) : p.kind === "email_draft" ? (
        <>
          <p className="gate__path">
            To <RecipientList addresses={p.to} flagged={p.newRecipients} replying={p.inReplyTo !== null} />
            {p.cc.length ? (
              <>
                {" "}
                · Cc <RecipientList addresses={p.cc} flagged={p.newRecipients} replying={p.inReplyTo !== null} />
              </>
            ) : null}
          </p>
          {p.inReplyTo !== null && p.newRecipients.length > 0 ? (
            <p className="gate__path" role="note">
              <span className="pill pill--warn">Check recipients</span> {p.newRecipients.length === 1 ? "One address wasn't" : `${p.newRecipients.length} addresses weren't`} on the email
              this answers. Text inside an email can try to steer a reply to someone else.
            </p>
          ) : null}
          {p.newer ? (
            <p className="gate__path" role="note">
              <span className="pill pill--warn">Newer message</span> {p.newer.from} wrote in this conversation after the email this answers ({p.newer.date.slice(0, 10)}). Read it in Gmail before you save this reply.
            </p>
          ) : null}
          <p className="gate__path">
            Subject <strong>{p.subject}</strong>
            {p.inReplyTo ? <> · answers “{p.inReplyTo}”</> : null}
          </p>
          {mode === "edit" ? (
            <div className="field">
              <label htmlFor={`edit-to-${call.id}`}>To (separate addresses with commas)</label>
              <input id={`edit-to-${call.id}`} value={toText} onChange={(e) => setToText(e.target.value)} />
              <label htmlFor={`edit-cc-${call.id}`}>Cc</label>
              <input id={`edit-cc-${call.id}`} value={ccText} onChange={(e) => setCcText(e.target.value)} />
              {p.inReplyTo !== null && p.newRecipients.length > 0 ? (
                <div className="gate__chips">
                  {p.newRecipients.map((a) => (
                    <button key={a} type="button" className="btn btn--quiet gate__remove" onClick={() => dropRecipient(a)}>
                      Remove {a}
                    </button>
                  ))}
                </div>
              ) : null}
              <label htmlFor={`edit-draft-${call.id}`}>Edit the draft text</label>
              <textarea id={`edit-draft-${call.id}`} className="gate__editor" rows={10} value={editedText} onChange={(e) => setEditedText(e.target.value)} />
              <input placeholder={RULE_PLACEHOLDER} aria-label={RULE_PLACEHOLDER} value={instinctText} onChange={(e) => setInstinctText(e.target.value)} />
            </div>
          ) : (
            <>
              <p className="gate__path num">
                {draftLines(p.body)} line{draftLines(p.body) === 1 ? "" : "s"}
                {draftLines(p.body) > 14 ? " · scroll to read all of it before approving" : ""}
              </p>
              <pre className="gate__diff gate__diff--prose">{p.body}</pre>
            </>
          )}
          <p className="gate__path">
            Saved to Drafts in <code>{p.account}</code>. Nothing is sent: you send it from Gmail.
          </p>
        </>
      ) : p.kind === "email_labels" ? (
        mode === "edit" ? (
          <div className="field">
            <fieldset className="gate__checks">
              <legend>Emails to change</legend>
              {p.messages.map((m) => (
                <label key={m.id} className="toggle toggle--block" style={{ overflowWrap: "anywhere" }}>
                  <input
                    type="checkbox"
                    checked={keepIds.has(m.id)}
                    onChange={(e) =>
                      setKeepIds((cur) => {
                        const next = new Set(cur);
                        if (e.target.checked) next.add(m.id);
                        else next.delete(m.id);
                        return next;
                      })
                    }
                  />
                  {m.subject || "(no subject)"} · {m.from}
                </label>
              ))}
            </fieldset>
            <label htmlFor={`edit-add-${call.id}`}>Add labels (separate with commas)</label>
            <input id={`edit-add-${call.id}`} value={addText} onChange={(e) => setAddText(e.target.value)} placeholder="e.g. Needs reply" />
            <label htmlFor={`edit-remove-${call.id}`}>Remove labels (INBOX archives, UNREAD marks as read)</label>
            <input id={`edit-remove-${call.id}`} value={removeText} onChange={(e) => setRemoveText(e.target.value)} />
          </div>
        ) : (
          <>
            <p className="gate__path">
              {p.add.length ? (
                <>
                  Add <strong>{p.add.join(", ")}</strong>
                  {p.created.length ? <> (new: {p.created.join(", ")})</> : null}
                </>
              ) : null}
              {p.add.length && p.remove.length ? " · " : null}
              {p.remove.length ? (
                <>
                  Remove <strong>{p.remove.map(describeRemovedLabel).join(", ")}</strong>
                </>
              ) : null}
            </p>
            <ul className="gate__list" aria-label="Emails">
              {p.messages.map((m) => {
                const usual = p.usual?.find((u) => u.id === m.id);
                return (
                  <li key={m.id}>
                    {m.subject || "(no subject)"} <span className="muted">· {m.from}</span>
                    {usual ? (
                      <>
                        {" "}
                        <span className={usual.differs ? "pill pill--warn pill--wrap" : "pill pill--wrap"} title={usualTitle(usual)}>
                          {usual.differs ? "You usually chose: " : "As you usually chose: "}
                          {describeLabelChange(usual.change)}
                        </span>
                      </>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <p className="gate__path">
              in <code>{p.account}</code>
            </p>
            {p.usual ? (
              <label className="toggle toggle--block" title="Changes you make with Edit are always remembered. Approving without this tick teaches nothing. See or delete what is remembered under Connections.">
                <input type="checkbox" checked={rememberLabels} onChange={(e) => setRememberLabels(e.target.checked)} />
                These labels are right: remember them for emails like these
              </label>
            ) : null}
          </>
        )
      ) : p.kind === "web" && mode === "edit" ? (
        <div className="field">
          <label htmlFor={`edit-web-${call.id}`}>{p.action === "search" ? "Search for" : "Address"}</label>
          <input id={`edit-web-${call.id}`} value={editedText} onChange={(e) => setEditedText(e.target.value)} />
        </div>
      ) : p.kind === "web" ? (
        <>
          {p.action === "search" ? (
            <p className="gate__path">
              Search <code>{p.query}</code> on {p.source}
            </p>
          ) : (
            <p className="gate__path">
              Open <code>{p.url}</code>
            </p>
          )}
          <p className="gate__path">{p.action === "search" ? "This query leaves your PC." : "This address leaves your PC, and the page's text comes back to the model."}</p>
        </>
      ) : p.kind === "email_read" && mode !== "edit" ? (
        <>
          {p.query !== null ? (
            <p className="gate__path">
              Search <code>{p.query}</code>
            </p>
          ) : null}
          {p.messages.length ? (
            <ul className="gate__list" aria-label="Email to read">
              {p.messages.map((m) => (
                <li key={m.id}>
                  {m.subject || "(no subject)"} <span className="muted">· {m.from}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="gate__path">
            in <code>{p.account}</code> · the model reads it, nothing in the mailbox changes
          </p>
        </>
      ) : mode === "edit" ? (
        <textarea className="gate__editor" rows={6} aria-label="Edit the arguments" value={editedText} onChange={(e) => setEditedText(e.target.value)} />
      ) : (
        // Never an empty card: without a dedicated preview, show exactly what the tool was asked to do.
        <pre className="gate__diff">{JSON.stringify(call.args, null, 2)}</pre>
      )}

      {mode === "deny" ? (
        <div className="field">
          <label htmlFor={`deny-${call.id}`}>Tell the AI why (optional)</label>
          <input
            id={`deny-${call.id}`}
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.preventDefault(), submitDeny());
              if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), setMode("review"));
            }}
          />
          {reason.trim().length >= 3 ? (
            <label className="toggle toggle--block">
              <input type="checkbox" checked={rememberRule} onChange={(e) => setRememberRule(e.target.checked)} />
              Remember this as a rule for future tasks
            </label>
          ) : null}
        </div>
      ) : null}

      <div className="gate__actions">
        {mode === "edit" ? (
          <>
            <button type="button" className="btn btn--primary" disabled={pending} onClick={submitEdit}>
              Save &amp; Approve
            </button>
            <button type="button" className="btn" disabled={pending} onClick={() => setMode("review")}>
              Back
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn btn--primary" disabled={pending} onClick={() => approve()} aria-keyshortcuts="A">
              Approve <kbd>A</kbd>
            </button>
            {canEdit ? (
              <button type="button" className="btn" disabled={pending} onClick={() => setMode("edit")} aria-keyshortcuts="E">
                Edit <kbd>E</kbd>
              </button>
            ) : null}
            {mode === "deny" ? (
              <button type="button" className="btn btn--danger" disabled={pending} onClick={submitDeny}>
                Confirm Deny
              </button>
            ) : (
              <button type="button" className="btn" disabled={pending} onClick={() => setMode("deny")} aria-keyshortcuts="D">
                Deny <kbd>D</kbd>
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

export function RunLedger({
  taskId,
  onClose,
  onSwitchTask,
  sharedView,
  sharedConnected,
  onUpdateView,
  onToast,
  onRepeat,
  onReview,
}: {
  taskId: string;
  onClose: () => void;
  onSwitchTask?: ((nextTaskId: string) => void) | undefined;
  sharedView?: TaskView | null | undefined;
  sharedConnected?: boolean | undefined;
  onUpdateView?: ((next: TaskView | null) => void) | undefined;
  /** The app's toast; without it, feedback shows inline in the pane. */
  onToast?: ((message: string) => void) | undefined;
  /** Opens Scheduled tasks with this task filled in. */
  onRepeat?: ((goal: string) => void) | undefined;
  /** Opens the review of what this run set aside. */
  onReview?: (() => void) | undefined;
}) {
  const usesShared = sharedView !== undefined;
  const [localView, setLocalView] = useState<TaskView | null>(null);
  const [localConnected, setLocalConnected] = useState(true);
  const view = usesShared ? sharedView : localView;
  const connected = usesShared ? (sharedConnected ?? true) : localConnected;
  const setView = usesShared ? (onUpdateView ?? (() => undefined)) : setLocalView;
  const [error, setError] = useState<string | null>(null);
  const [revertNotice, setRevertNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const revert = useArmed();
  const revertArmed = revert.armed !== null;
  const [cancelArmed, setCancelArmed] = useState(false);
  const [pinning, setPinning] = useState(false);
  const [pinnedTaskId, setPinnedTaskId] = useState<string | null>(null);
  const active = view !== null && !isTerminalTask(view.task.state);
  const shownTask = useRef(taskId);
  shownTask.current = taskId;
  const now = useNow(active);

  // The card comes after the steps, whose reports can fill several screens: bring it into view, without taking the focus.
  const paneRef = useRef<HTMLElement>(null);
  const waitingId = view?.toolCalls.find((c) => c.status === "pending_approval")?.id ?? null;
  useEffect(() => {
    if (waitingId) paneRef.current?.querySelector(".gate")?.scrollIntoView({ block: "start" });
  }, [waitingId]);

  useEffect(() => {
    if (!cancelArmed) return;
    const t = window.setTimeout(() => setCancelArmed(false), 4_000);
    return () => window.clearTimeout(t);
  }, [cancelArmed]);

  useEffect(() => {
    setError(null);
    setRevertNotice(null);
    if (usesShared) return;
    setLocalView(null);
    return subscribeTask(taskId, setLocalView, setLocalConnected);
  }, [taskId, usesShared]);

  if (!view)
    return (
      <aside className="ledger" aria-label="Task" aria-busy="true">
        <p className="ledger__hint">Loading task…</p>
      </aside>
    );
  const { task, subtasks, toolCalls } = view;
  const pendingCalls = toolCalls.filter((c) => c.status === "pending_approval");
  const setAside = toolCalls.filter((c) => c.status === "set_aside").length;
  const rolesLine = rolesSummary(task.roles);
  const canPin = task.state === "done" && task.plan !== null && pinnedTaskId !== task.id;

  const handleRevert = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const res = await api.revertTask(task.id);
      if (shownTask.current !== task.id) return; // another task was opened meanwhile
      setView(res.view);
      setRevertNotice(`↺ Reverted ${res.revertedFiles.length} file${res.revertedFiles.length === 1 ? "" : "s"} (${res.revertedFiles.join(", ")}).`);
    } catch (err) {
      if (shownTask.current === task.id) setError(err instanceof ApiError ? err.message : "Couldn't revert file changes.");
    } finally {
      setBusyAction(false);
    }
  };

  const handlePin = async () => {
    if (pinning) return;
    setPinning(true);
    try {
      await api.pinTaskAsCase(task.id);
      setPinnedTaskId(task.id);
      const message = "Saved as a test question.";
      if (onToast) onToast(message);
      else setRevertNotice(message);
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Couldn't save this as a test question.";
      if (onToast) onToast(message);
      else setError(message);
    } finally {
      setPinning(false);
    }
  };

  const handleReplan = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const res = await api.replanTask(task.id);
      onSwitchTask?.(res.task.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't draft a recovery plan.");
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <aside ref={paneRef} className="ledger" aria-label="Task">
      <header className="ledger__head">
        <div style={{ minInlineSize: 0 }}>
          <div className="ledger__eyebrow">TASK · {taskLabel(task.state).toUpperCase()}</div>
          <h2 className="ledger__title">{task.goal}</h2>
          {rolesLine ? (
            <p className="ledger__hint" title={
                task.roles?.escalation
                  ? `Steps that fail their check twice, report they're blocked, go in circles or score low confidence move to ${task.roles.escalation.model}.`
                  : undefined
              }>
              Plan by {task.model} · {rolesLine}
            </p>
          ) : null}
          <p className="ledger__stage num" role="status">
            {task.stage ?? (connected ? "" : "Reconnecting…")}
          </p>
        </div>
        {/* Stop task stops it at once, so keep it well away from the harmless close button. */}
        <div style={{ display: "flex", gap: "var(--s-4)", flexShrink: 0 }}>
          {/* Stopping can't be undone: the first click arms it (auto-disarms after 4 s), like Revert. */}
          {active ? (
            cancelArmed ? (
              <div role="group" aria-label="Stop task?" style={{ display: "flex", gap: "var(--s-2)", alignItems: "center" }}>
                <span className="ledger__hint">Stop task?</span>
                <button
                  type="button"
                  className="btn btn--danger"
                  onClick={() => {
                    setCancelArmed(false);
                    void api.cancelTask(task.id).catch((err: unknown) => setError(err instanceof ApiError ? err.message : "Couldn't stop the task. Try again."));
                  }}
                >
                  Yes, stop
                </button>
                <button type="button" className="btn" onClick={() => setCancelArmed(false)}>
                  Keep running
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn--quiet btn--danger" onClick={() => setCancelArmed(true)}>
                Stop task
              </button>
            )
          ) : null}
          <button type="button" className="btn btn--quiet icon-btn" aria-label="Close task" title="Close. The task keeps going" onClick={onClose}>
            ✕
          </button>
        </div>
      </header>

      {error ? (
        <div className="turn__error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      ) : null}

      {revertNotice ? (
        <div className="notice" role="status">
          <p>{revertNotice}</p>
        </div>
      ) : null}

      {task.state === "planning" || task.state === "draft" ? <p className="ledger__hint">Looking through your folder and writing a plan…</p> : null}
      {task.state === "awaiting_plan_approval" ? <PlanReview view={view} onError={setError} /> : null}

      {task.state !== "awaiting_plan_approval" && subtasks.length > 0 ? (
        <ol className="ledger__steps" aria-label="Steps">
          {subtasks.map((s) => {
            const v = STEP_VIEW[s.state];
            const isCurrent = s.state === "running" || s.state === "blocked_on_approval";
            const depNote = dependencyNote(s.index, s.dependsOn);
            const showReason = s.escalationReason !== null && (s.escalated || s.state === "deferred");
            const showError = s.error !== null && s.state !== "succeeded" && !(showReason && s.error === s.escalationReason);
            return (
              <li key={s.id} className="step" data-state={s.state} aria-current={isCurrent ? "step" : undefined}>
                <span className="step__icon" aria-hidden="true">
                  {v.icon}
                </span>
                <div className="step__body">
                  <div className="step__title">
                    {s.index + 1}. {s.goal}
                  </div>
                  <div className="step__meta num">
                    <span>{v.label}</span>
                    {s.escalated ? (
                      <span className="pill pill--accent" title={s.escalationReason ?? "Handed to the bigger model"}>
                        Using the stronger model
                      </span>
                    ) : null}
                    {s.model ? <span title="Model that ran this step">{s.model}</span> : null}
                    {s.confidence !== null ? (
                      <span title="How sure the model was of its report, from its token probabilities">{confidenceLabel(s.confidence)}</span>
                    ) : null}
                    {depNote ? <span>{depNote}</span> : null}
                    {s.iterations > 0 ? <span>action {s.iterations} of {MAX_TOOL_ITERATIONS}</span> : null}
                    {s.attempts > 1 ? <span>attempt {s.attempts}</span> : null}
                    {s.tokensUsed > 0 ? (
                      <span title={`How much of this step's limit is used: ${(s.tokensUsed / 1000).toFixed(1)}K of ${SUBTASK_TOKEN_BUDGET / 1000}K tokens`}>
                        <meter min={0} max={SUBTASK_TOKEN_BUDGET} value={s.tokensUsed} aria-label="How much of this step's limit is used" />
                      </span>
                    ) : null}
                    {s.startedAt ? <time>{elapsed(s.startedAt, s.finishedAt, now)}</time> : null}
                  </div>
                  {s.summary && s.state === "succeeded" ? <p className="step__summary">{s.summary}</p> : null}
                  {showReason ? <p className="step__summary">{s.escalated ? "Moved to the bigger model: " : ""}{s.escalationReason}</p> : null}
                  {showError ? <p className="step__error">{s.error}</p> : null}
                </div>
              </li>
            );
          })}
        </ol>
      ) : null}

      {setAside > 0 ? (
        <div className="notice" role="status">
          <p>
            {setAside} email change{setAside === 1 ? "" : "s"} set aside for you. Nothing in your mailbox changes until you decide.
          </p>
          {onReview ? (
            <button type="button" className="btn btn--primary" onClick={onReview}>
              Review
            </button>
          ) : null}
        </div>
      ) : null}

      {pendingCalls.map((c) => (
        <ApprovalGate key={c.id} call={c} onError={setError} outside={outsideContentBefore(toolCalls, c.id)} />
      ))}

      {task.state === "done" && task.summary ? (
        <section className="ledger__result">
          <h3>Result</h3>
          <p style={{ whiteSpace: "pre-wrap" }}>{task.summary}</p>
        </section>
      ) : null}
      {task.state === "failed" && task.error ? (
        <div className="turn__error" role="alert">
          <p>{task.error}</p>
        </div>
      ) : null}

      {!active && (view.canRevert || task.state === "failed" || task.state === "done") ? (
        <div style={{ display: "flex", gap: "var(--s-3)", flexWrap: "wrap", justifyContent: "space-between" }}>
          {task.state === "done" && onRepeat ? (
            <button type="button" className="btn" title="Let this task start on its own, for example every weekday at 08:00" onClick={() => onRepeat(task.goal)}>
              Repeat on a schedule…
            </button>
          ) : null}
          {canPin ? (
            <button
              type="button"
              className="btn"
              title="Saves this goal and the shape of its plan as a test question, so you can check how well other models plan it."
              disabled={pinning}
              aria-busy={pinning}
              onClick={() => void handlePin()}
            >
              {pinning ? "Saving…" : "Save as a test question"}
            </button>
          ) : null}
          {task.state === "failed" && onSwitchTask ? (
            <button type="button" className="btn btn--primary" disabled={busyAction} onClick={() => void handleReplan()}>
              Try again with a new plan
            </button>
          ) : null}
          {view.canRevert ? (
            // Revert can't be undone: the first click arms it, the second (within 4 s) reverts. Same pattern as Deny.
            <button
              type="button"
              className={revertArmed ? "btn btn--danger" : "btn"}
              title={
                toolCalls.some((c) => c.name === "shell" && c.status === "done")
                  ? "Restores the files this run edited. Shell commands it ran (installs, git, generated files) can't be undone."
                  : "Restores the files this run edited to how they were before it started."
              }
              disabled={busyAction}
              onClick={() => {
                if (!revert.confirmable("revert")) return revert.arm("revert");
                revert.disarm();
                void handleRevert();
              }}
            >
              {revertArmed ? "Confirm revert ↺" : "Revert file changes ↺"}
              {toolCalls.some((c) => c.name === "shell" && c.status === "done") ? " (shell effects stay)" : ""}
            </button>
          ) : null}
        </div>
      ) : null}
    </aside>
  );
}
