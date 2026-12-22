import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import type { ChatAttachment, CognitiveEffort, EngineStatus, IntelligenceReceipt, MailLookup, ReceiptTimings, StoredMessage, Workspace } from "@co/core";
import { Markdown } from "../lib/markdown.tsx";
import { formatSeconds, modKey } from "../lib/format.ts";
import { formatDuration, promptTokensNote, timingSegments } from "../lib/receipt-timings.ts";
import { useDelayedFlag, useNow } from "../lib/hooks.ts";
import type { ThreadState } from "../state/useThread.ts";
import { PinCaseDialog, type PinTarget } from "./PinCaseDialog.tsx";
import { citationLabel, citationPill, citationSummary } from "../lib/citation-view.ts";
import { mailLookupLine, mailPillLabel } from "../lib/mail-view.ts";
import { ClaimSection } from "./ClaimSection.tsx";
import { claimPill, documentPill, documentSummary } from "../lib/claim-view.ts";
import { writingPill, writingSummary } from "../lib/writing-check-view.ts";
import { READINESS_LABELS, readiness, type FolderSearch, type ReadinessAction } from "../lib/readiness.ts";
import { ApiError, api, ocrDocument } from "../api/client.ts";
import { ATTACH_ACTION_LABELS, pdfAttachNote, type AttachAction } from "../lib/attach-note.ts";

const PIN_THRESHOLD_PX = 48;

const EFFORT_OPTIONS: readonly { id: CognitiveEffort; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Picks the right speed for each question" },
  { id: "instant", label: "Instant", hint: "Fastest answers, no step-by-step thinking" },
  { id: "balanced", label: "Balanced", hint: "Thinks briefly before answering" },
  { id: "deep", label: "Deep", hint: "Thinks longest and double-checks math and code (slower)" },
];

interface Props {
  readonly thread: ThreadState;
  readonly status: EngineStatus | null;
  readonly selectionLabel: string | null;
  readonly blockedReason: string | null;
  /** While setup finishes, a chat message may still be sent: the Desk holds it until a model is ready. */
  readonly canQueueWhileBlocked?: boolean;
  /** Button on the blocked notice (defaults to "Set up"). */
  readonly blockedActionLabel?: string;
  /** A message sent during setup, shown until it goes out. */
  readonly queuedText: string | null;
  readonly onEditQueued: () => void;
  /** The chosen folder and whether chat can search it yet. */
  readonly folderState: { readonly name: string; readonly search: FolderSearch } | null;
  readonly onPrepareFolder: () => void;
  readonly onOpenTaskModels: () => void;
  readonly effort: CognitiveEffort;
  readonly onEffortChange: (effort: CognitiveEffort) => void;
  readonly groundInWorkspace: boolean;
  readonly onGroundInWorkspaceChange: (on: boolean) => void;
  readonly writingMode: "normal" | "academic_ieee";
  readonly onWritingModeChange: (mode: "normal" | "academic_ieee") => void;
  readonly webResearch: boolean;
  readonly onWebResearchChange: (on: boolean) => void;
  readonly onLookUp: (question: string) => void;
  /** A message to scroll to once its chat is loaded; `nonce` makes the same one work twice. */
  readonly jumpTo: { readonly id: string; readonly nonce: number } | null;
  readonly onSend: (content: string, attachment?: ChatAttachment) => Promise<boolean>;
  readonly onRemoveDocument: () => void;
  readonly largerModel: string | null;
  readonly onUseLargerModel: () => void;
  readonly onStop: () => void;
  readonly onDismissError: () => void;
  readonly onOpenEngines: () => void;
  readonly onRetryLoad: () => void;
  readonly mode: "chat" | "delegate";
  readonly onModeChange: (mode: "chat" | "delegate") => void;
  /** The Gear Train worker model for task steps, when one is picked (shown in the delegate bar). */
  readonly stepModel?: string | null;
  readonly workspaces: readonly Workspace[];
  readonly workspaceId: string | null;
  readonly onWorkspaceChange: (id: string) => void;
  readonly onOpenWorkspaces: () => void;
  /** Opens Scheduled tasks with the composer's text as the task. */
  readonly onOpenSchedules?: (goal: string) => void;
  readonly onDelegate: (goal: string) => Promise<boolean>;
  /** The start screen, given a way to put text into the message box. */
  readonly renderHome: (fill: (text: string) => void, actions: { readonly pickFile: () => void }) => ReactNode;
  /** Gmail is connected: tasks may be about the inbox, so the placeholder suggests one. */
  readonly gmailConnected: boolean;
  /** Text put into the composer from elsewhere (a new nonce each time). */
  readonly seed: { readonly text: string; readonly nonce: number; readonly attachment?: ChatAttachment } | null;
  /** Called once the seed has filled the composer, so a remount doesn't fill it again. */
  readonly onSeedUsed: () => void;
  readonly onUseNotesFolder: () => void;
  readonly onGetImageModel: () => void;
}

function usageLine(m: StoredMessage): string[] {
  const parts: string[] = [];
  if (m.model) parts.push(m.model);
  // ~0.75 English words per token: a plain-language speed. The exact token figures live in usageTitle().
  if (m.usage?.tokensPerSecond) parts.push(`~${Math.max(1, Math.round(m.usage.tokensPerSecond * 0.75))} words/sec`);
  if (m.usage?.completionTokens) parts.push(`~${Math.max(1, Math.round(m.usage.completionTokens * 0.75)).toLocaleString()} words`);
  if (m.status === "aborted") parts.push("stopped");
  if (m.usage?.truncated) parts.push("cut off at the length limit");
  return parts;
}

/** Exact engine figures for the turn header tooltip. */
function usageTitle(m: StoredMessage): string | undefined {
  const parts: string[] = [];
  if (m.usage?.tokensPerSecond) parts.push(`${Math.round(m.usage.tokensPerSecond)} tok/s`);
  if (m.usage?.prefillTokensPerSecond) parts.push(`prefill ${Math.round(m.usage.prefillTokensPerSecond)} tok/s`);
  if (m.usage?.completionTokens) parts.push(`${m.usage.completionTokens.toLocaleString()} tokens`);
  return parts.length ? parts.join(" · ") : undefined;
}

const EFFORT_PLAIN: Readonly<Record<CognitiveEffort, string>> = { auto: "Auto", instant: "Instant", balanced: "Balanced", deep: "Deep" };

function ReceiptBadges({ r }: { r: IntelligenceReceipt }) {
  return (
    <div className="receipt-badges">
      <span className="pill" title={r.effortReason}>
        {r.effortRequested === "auto" ? `Auto → ${EFFORT_PLAIN[r.effortResolved]}` : EFFORT_PLAIN[r.effortResolved]}
      </span>
      {r.thinkingTokensSavedEstimate ? (
        <span className="pill pill--ok" title="A simple question, so it skipped step-by-step thinking">
          Answered quickly
        </span>
      ) : null}
      {r.oscillationStopped ? (
        <span className="pill pill--warn" title="It kept repeating the same thoughts, so Clockwork told it to answer">
          Stopped going in circles
        </span>
      ) : null}
      {r.budgetForcedCount ? (
        <span className="pill pill--accent" title="It was asked to look again before answering">
          Double-checked its reasoning
        </span>
      ) : null}
      {r.palCalls?.length ? (
        <span className="pill pill--ok" title="Worked out by a small program on this PC, not guessed">
          Calculated with real math ({r.palCalls.length})
        </span>
      ) : null}
      {r.mailLookups?.length ? <MailPill lookups={r.mailLookups} /> : null}
      {r.codeVerification && r.codeVerification.checkedBlocks > 0 ? (
        <span className="pill pill--ok">
          {r.codeVerification.repaired ? "Fixed its own code ✓" : `Checked ${r.codeVerification.checkedBlocks} code block${r.codeVerification.checkedBlocks === 1 ? "" : "s"} ✓`}
        </span>
      ) : null}
      {r.citationCheck ? <CitationPill check={r.citationCheck} /> : null}
      {r.writingCheck ? <WritingPill check={r.writingCheck} /> : null}
      {r.rag && r.rag.retrieved > 0 ? (
        <span className="pill pill--accent" title={r.rag.mode === "hybrid" ? "Found by words and by meaning" : "Found by exact words"}>
          Used {r.rag.retrieved} passage{r.rag.retrieved === 1 ? "" : "s"} from your files
        </span>
      ) : null}
      {r.document ? <DocumentPill doc={r.document} /> : null}
      {r.claimCheck ? <ClaimPill check={r.claimCheck} /> : null}
      {r.learnedFromEdits ? <span className="pill pill--accent" title="Earlier drafts you changed were shown to the model as examples. See them under Connections.">Used your earlier edits</span> : null}
    </div>
  );
}

function DocumentPill({ doc }: { doc: NonNullable<IntelligenceReceipt["document"]> }) {
  const { label, ok } = documentPill(doc);
  return <span className={ok ? "pill pill--accent" : "pill pill--warn"} title={documentSummary(doc)}>{label}</span>;
}

function ClaimPill({ check }: { check: NonNullable<IntelligenceReceipt["claimCheck"]> }) {
  const { label, ok } = claimPill(check);
  return <span className={ok ? "pill pill--ok" : "pill pill--warn"}>{label}</span>;
}

/** Receipt complications: where the turn's time went, as one segmented bar plus a plain-label legend. */
function ReceiptTimingDial({ t }: { t: ReceiptTimings }) {
  const segments = timingSegments(t);
  const note = promptTokensNote(t);
  if (segments.length === 0 && !note) return null;
  return (
    <div className="receipt__section vram-breakdown">
      <strong>Where the time went:</strong>
      {segments.length > 0 ? (
        <div className="vram-seg" role="img" aria-label={segments.map((s) => `${s.label} ${formatDuration(s.ms)}`).join(", ")}>
          {segments.map((s) => (
            <span key={s.key} style={{ flex: s.ms, background: s.color }} title={`${s.label}: ${formatDuration(s.ms)}`} />
          ))}
        </div>
      ) : null}
      <div className="vram-legend">
        {segments.map((s) => (
          <span key={s.key}>
            <span aria-hidden="true" style={{ color: s.color }}>●</span> {s.label} {formatDuration(s.ms)}
          </span>
        ))}
        {note ? <span>{note}</span> : null}
      </div>
    </div>
  );
}

function GlassBoxReceipt({ message }: { message: StoredMessage }) {
  const r = message.receipt;
  if (!r) return null;
  return (
    <details className="receipt">
      <summary>
        <span>How this answer was made</span>
        <ReceiptBadges r={r} />
      </summary>
      <div className="receipt__body num">
        <div>
          <strong>Thinking level:</strong> {EFFORT_PLAIN[r.effortResolved]}
          {r.thinkingBudgetTokens > 0 ? " · thought step by step before answering" : " · answered directly, no step-by-step thinking"}
          
        </div>
        {r.compactedTurns ? (
          <div>
            <strong>Long chat:</strong> {r.compactedTurns} older messages were summarised to save room
          </div>
        ) : null}
        {r.timings ? <ReceiptTimingDial t={r.timings} /> : null}
        {r.oscillationStopped && r.oscillationReason ? (
          <div>
            <strong>Stopped going in circles:</strong> {r.oscillationReason}
          </div>
        ) : null}
        {r.palCalls?.length ? (
          <div className="receipt__section">
            <strong>Calculations it ran:</strong>
            {r.palCalls.map((c, idx) => (
              <pre key={idx} className="receipt__code">
                {`// ${c.tool} (${c.durationMs} ms)\n${c.code}\n=> ${c.output}`}
              </pre>
            ))}
          </div>
        ) : null}
        {r.mailLookups?.length ? (
          <div className="receipt__section">
            <strong>Looked in your Gmail:</strong>
            <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }}>
              {r.mailLookups.map((m, idx) => (
                <li key={idx}>{mailLookupLine(m)}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {r.codeVerification?.notes.length ? (
          <div>
            <strong>Code check:</strong> {r.codeVerification.notes.join(" · ")}
          </div>
        ) : null}
        {r.citationCheck ? (
          <div>
            <strong>Citation check:</strong> {citationSummary(r.citationCheck)}
            {r.citationCheck.problems.length ? (
              <ul className="gate__list">
                {r.citationCheck.problems.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {r.writingCheck ? (
          <div>
            <strong>Writing check:</strong> {writingSummary(r.writingCheck)}
            {r.writingCheck.problems.length ? (
              <ul className="gate__list">
                {r.writingCheck.problems.map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {r.searchedAs ? (
          <div>
            <strong>Searched for:</strong> {r.searchedAs}
          </div>
        ) : null}
        {r.document ? (
          <div>
            <strong>Document:</strong> {documentSummary(r.document)}
          </div>
        ) : null}
        {r.claimCheck ? <ClaimSection messageId={message.id} check={r.claimCheck} /> : null}
        {r.rag?.citations.length ? (
          <div className="receipt__section">
            <strong>Sources from your files:</strong>
            <ul className="receipt__citations">
              {r.rag.citations.map((c, idx) => (
                <li key={idx}>
                  <code>{citationLabel(c)}</code>{" "}
                  <span>— {c.snippet.slice(0, 120)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <details className="receipt__tech">
          <summary>Technical details</summary>
          {r.profile ? (
            <div title="The sampling settings (temperature and similar) from this model family's published guidance. A +u suffix means your saved adjustments were applied on top.">
              <strong>Sampling profile:</strong> <code>{r.profile}</code>
            </div>
          ) : null}
          <div>
            <strong>Cognitive route:</strong> {r.effortRequested} → {r.effortResolved} · {r.effortReason}
            {r.thinkingBudgetTokens > 0 ? ` (cap ${r.thinkingBudgetTokens.toLocaleString()} tok)` : " (/no_think)"}
            {r.promptSanitizedForThinking ? " · stripped redundant manual CoT" : ""}
            {r.conciseCotApplied ? " · concise CoT active" : ""}
            {r.thinkingTokensSavedEstimate ? ` · ~${r.thinkingTokensSavedEstimate} overthinking tok saved (LRM)` : ""}
          </div>
          <div>
            <strong>Context hygiene:</strong> {r.activeHistoryTokens.toLocaleString()} active history tokens inside{" "}
            {(r.rulerSafeCtx / 1024).toFixed(0)}K RULER safe ceiling (allocated {(r.numCtx / 1024).toFixed(0)}K)
            {r.compactedTurns ? ` · ${r.compactedTurns} older turns compacted into ledger` : ""}
          </div>
          {r.oscillationStopped ? <div><strong>Oscillation guard:</strong> {r.oscillationReason ?? "early-exit overthinking guard"}</div> : null}
          {r.budgetForcedCount ? <div><strong>s1 budget forcing:</strong> Wait injected {r.budgetForcedCount}× on premature &lt;/think&gt;</div> : null}
          {r.palCalls?.length ? (
            <div>
              <strong>Deterministic PAL sandbox:</strong> {r.palCalls.length} call{r.palCalls.length === 1 ? "" : "s"} ({r.palCalls.map((c) => c.tool).join(", ")}) in an air-gapped Node/SQLite child process
            </div>
          ) : null}
          {r.codeVerification && r.codeVerification.checkedBlocks > 0 ? (
            <div>
              <strong>Extrinsic verifier:</strong> {r.codeVerification.checkedBlocks} fenced block{r.codeVerification.checkedBlocks === 1 ? "" : "s"}
              {r.codeVerification.repaired ? " · 1-pass self-repair applied" : ""}
            </div>
          ) : null}
          {r.rag ? (
            <div>
              <strong>Grounded citations:</strong> mode {r.rag.mode.toUpperCase()} · {r.rag.retrieved} chunk{r.rag.retrieved === 1 ? "" : "s"} · CRAG: {r.rag.cragStatus}
            </div>
          ) : null}
          {r.divideAndConquerChunks ? <div><strong>Divide-and-Conquer:</strong> {r.divideAndConquerChunks} chunks</div> : null}
        </details>
      </div>
    </details>
  );
}

/**
 * Memoised: finished messages keep their object identity while a reply streams, so history turns skip
 * re-rendering and Markdown re-parsing on every streamed frame. onRetry is null for every turn while streaming.
 */
const Turn = memo(function Turn({
  message,
  found,
  onRetry,
  prompt,
  onPin,
  onLookUp,
}: {
  message: StoredMessage;
  /** The message a search led to. */
  found: boolean;
  onRetry: (() => void) | null;
  /** The user message this answer replied to; null when there is none to pin. */
  prompt: string | null;
  onPin: (target: PinTarget) => void;
  /** Opens a research report with this question filled in. */
  onLookUp: (question: string) => void;
}) {
  if (message.role === "user") {
    return (
      <article className="turn turn--user" aria-label="You" id={`m-${message.id}`} data-found={found || undefined}>
        <div className="turn__body">{message.content}</div>
      </article>
    );
  }
  return (
    <article className="turn turn--assistant" aria-label="Assistant" id={`m-${message.id}`} data-found={found || undefined}>
      <header className="turn__meta num" title={usageTitle(message)}>
        {usageLine(message).map((p) => (
          <span key={p}>{p}</span>
        ))}
      </header>
      {message.thinking ? (
        <details className="thinking">
          <summary>Thinking</summary>
          <div className="thinking__body">{message.thinking}</div>
        </details>
      ) : null}
      {message.content ? <Markdown source={message.content} /> : null}
      {message.receipt?.fromMemory && message.status === "complete" ? (
        <p className="memory-note">
          From the model's memory. Nothing was looked up.
          {prompt ? (
            <button type="button" className="btn btn--quiet" title="Opens a research report with this question. You approve each search before it is sent." onClick={() => onLookUp(prompt)}>
              Look this up
            </button>
          ) : null}
        </p>
      ) : null}
      {message.receipt ? <GlassBoxReceipt message={message} /> : null}
      {prompt && message.content && message.status === "complete" ? (
        <div className="turn__actions">
          <button
            type="button"
            className="btn btn--quiet"
            title="Save this question with a check, so you can test any model against it later"
            onClick={() => onPin({ prompt, answer: message.content })}
          >
            Save as a test question
          </button>
        </div>
      ) : null}
      {message.status === "error" ? (
        <div className="turn__error" role="alert">
          <p>{message.error ?? "The reply failed."}</p>
          {onRetry ? (
            <button type="button" className="btn" onClick={onRetry}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
});

function DraftTurn({ thread, status }: { thread: ThreadState; status: EngineStatus | null }) {
  const draft = thread.draft;
  const waiting = draft !== null && draft.phase !== "streaming";
  const showWaiting = useDelayedFlag(waiting);
  const now = useNow(waiting);
  if (!draft) return null;
  const elapsed = now - draft.startedAt;
  const swap = status?.swap;
  // Cold start: nothing resident yet, or the model serving this request isn't resident (still loading into memory).
  const active = status?.activeRequest ?? null;
  const coldStart =
    !status || status.resident.length === 0 || (active !== null && !status.resident.some((m) => m.provider === active.provider && m.model === active.model));
  let waitingText = "Sending…";
  if (draft.phase === "queued") waitingText = `Waiting for the engine · position ${draft.queuePosition} in the queue`;
  if (draft.phase === "loading") {
    waitingText = swap
      ? `Loading ${swap.to} onto your graphics card · about ${formatSeconds(Math.max(0, swap.estMs - (now - Date.parse(swap.startedAt))))} left`
      : coldStart
        ? `Warming up the model — the first reply takes a little longer · ${formatSeconds(elapsed)}`
        : `Thinking… · ${formatSeconds(elapsed)}`;
  }
  return (
    <article className="turn turn--assistant" aria-label="Assistant" aria-busy="true">
      {draft.ragCitations.length > 0 || draft.palCalls.length > 0 || draft.mailLookups.length > 0 || draft.verificationNote ? (
        <div className="receipt-badges">
          {draft.ragMode ? (
            <span className="pill pill--accent" title={draft.ragMode === "hybrid" ? "Found by words and by meaning" : "Found by exact words"}>
              Using {draft.ragCitations.length} passage{draft.ragCitations.length === 1 ? "" : "s"} from your files
            </span>
          ) : null}
          {draft.palCalls.map((c, i) => (
            <span key={i} className="pill pill--ok" title="Worked out by a small program on this PC, not guessed">
              Calculated with real math ✓
            </span>
          ))}
          {draft.mailLookups.length > 0 ? <MailPill lookups={draft.mailLookups} /> : null}
          {draft.verificationNote ? <span className="pill pill--warn pill--wrap">{draft.verificationNote}</span> : null}
        </div>
      ) : null}
      {draft.thinking ? (
        <details className="thinking" open={draft.content === ""}>
          <summary>Thinking{draft.content === "" ? "…" : ""}</summary>
          <div className="thinking__body">{draft.thinking}</div>
        </details>
      ) : null}
      {draft.content ? (
        <div>
          <Markdown source={draft.content} />
          <span className="caret" aria-hidden="true" />
        </div>
      ) : waiting && showWaiting ? (
        <p className="turn__meta num" role="status">
          {waitingText}
        </p>
      ) : null}
    </article>
  );
}

function CitationPill({ check }: { readonly check: NonNullable<IntelligenceReceipt["citationCheck"]> }) {
  const pill = citationPill(check);
  return (
    <span className={pill.ok ? "pill pill--ok" : "pill pill--warn"} title={citationSummary(check)}>
      {pill.label}
    </span>
  );
}

function WritingPill({ check }: { readonly check: NonNullable<IntelligenceReceipt["writingCheck"]> }) {
  const pill = writingPill(check);
  return (
    <span className={pill.ok ? "pill pill--ok" : "pill pill--warn"} title={writingSummary(check)}>
      {pill.label}
    </span>
  );
}

function MailPill({ lookups }: { readonly lookups: readonly MailLookup[] }) {
  const ok = lookups.some((l) => l.ok);
  return (
    <span className={ok ? "pill pill--accent" : "pill pill--warn"} title={lookups.map(mailLookupLine).join("\n")}>
      {mailPillLabel(lookups)}
    </span>
  );
}

export function Thread(props: Props) {
  const { thread, status } = props;
  // A queueable block (setup in progress) doesn't stop chat sends; it still blocks delegating.
  const blockedReason = props.canQueueWhileBlocked && props.mode === "chat" ? null : props.blockedReason;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  // A PDF is read on the server first; while that runs the composer shows which file, then any caveat about it.
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const [attachNote, setAttachNote] = useState<string | null>(null);
  const [attachAction, setAttachAction] = useState<AttachAction | null>(null);
  // Reading scanned pages can take minutes on a local vision model, so it can be stopped.
  const [ocrStop, setOcrStop] = useState<AbortController | null>(null);
  // One document read at a time, whichever button started it (CB-B2); a running page read stops with the composer (CB-B3).
  const readingRef = useRef(false);
  /** The PDF last attached, for reading its tables on request. */
  const pdfRef = useRef<File | null>(null);
  const ocrRef = useRef<AbortController | null>(null);
  useEffect(() => () => ocrRef.current?.abort(), []);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const streaming = thread.draft !== null;
  const messages = thread.messages;
  const [pinTarget, setPinTarget] = useState<PinTarget | null>(null);
  // Stable, so memoised turns don't re-render while a reply streams.
  const onPin = useCallback((target: PinTarget) => setPinTarget(target), []);
  const closePin = useCallback(() => setPinTarget(null), []);
  /** For each assistant message, the user message right before it (what a pinned case would send). */
  const promptFor = useMemo(() => {
    const out = new Map<string, string>();
    let lastUser: string | null = null;
    for (const m of messages) {
      if (m.role === "user") lastUser = m.content;
      else if (m.role === "assistant" && lastUser) out.set(m.id, lastUser);
    }
    return out;
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setPinned(el.scrollHeight - el.scrollTop - el.clientHeight < PIN_THRESHOLD_PX);
  };

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && pinned && (messages.length > 0 || thread.draft !== null)) el.scrollTop = el.scrollHeight;
  }, [messages, thread.draft?.content, thread.draft?.thinking, thread.draft?.phase, pinned]);

  const [foundId, setFoundId] = useState<string | null>(null);
  const jumped = useRef(0);
  useEffect(() => {
    const target = props.jumpTo;
    if (!target || jumped.current === target.nonce || !messages.some((m) => m.id === target.id)) return;
    jumped.current = target.nonce;
    setPinned(false);
    setFoundId(target.id);
    document.getElementById(`m-${target.id}`)?.scrollIntoView({ block: "center" });
  }, [props.jumpTo, messages]);

  useEffect(() => {
    if (thread.conversation === null) inputRef.current?.focus();
  }, [thread.conversation]);

  const autosize = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };

  const fillComposer = (value: string) => {
    setText(value);
    inputRef.current?.focus();
    requestAnimationFrame(() => {
      autosize();
      // A blank to fill in, like [your topic], is selected so typing replaces it.
      const blank = /\[your [^\]]+\]/.exec(value);
      if (blank) inputRef.current?.setSelectionRange(blank.index, blank.index + blank[0].length);
    });
  };
  const pickFile = () => {
    if (!readingRef.current) fileInputRef.current?.click();
  };

  const seedNonce = props.seed?.nonce;
  useEffect(() => {
    if (!props.seed) return;
    fillComposer(props.seed.text);
    if (props.seed.attachment) setAttachment(props.seed.attachment);
    props.onSeedUsed();
    // only a new seed (new nonce) fills the composer
  }, [seedNonce]);

  const attachFile = async (file: File) => {
    setAttachNote(null);
    setAttachAction(null);
    if (readingRef.current) return;
    if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
      readingRef.current = true;
      setReadingFile(`Reading ${file.name}…`);
      try {
        let doc = await api.extractDocument(file);
        let stopped = false;
        if (doc.scannedPages.length > 0 && doc.ocrModel) {
          const stop = new AbortController();
          ocrRef.current = stop;
          setOcrStop(stop);
          setReadingFile(`Reading scanned pages of ${file.name} with ${doc.ocrModel}…`);
          const read = await ocrDocument(file, (done, total, model) => setReadingFile(`Reading scanned pages of ${file.name} with ${model}: ${done} of ${total}`), stop.signal);
          if (read) doc = read;
          else stopped = true;
        }
        const note = pdfAttachNote(file.name, doc);
        setAttachNote(stopped ? `You stopped reading the page pictures, so they're left out. ${note.attach ? "" : note.message ?? ""}`.trim() : note.message);
        setAttachAction(stopped ? null : note.action);
        if (note.attach) {
          pdfRef.current = file;
          setAttachment({ name: file.name, content: doc.text });
          // A first prompt for the most common job, only when the user hasn't started typing (read live: OCR can take minutes).
          if (!inputRef.current?.value.trim()) fillComposer("Summarise this PDF in 5 bullet points, with page numbers.");
        }
      } catch (err) {
        setAttachNote(err instanceof ApiError ? err.message : "Couldn't read that PDF.");
      } finally {
        readingRef.current = false;
        ocrRef.current = null;
        setOcrStop(null);
        setReadingFile(null);
      }
      return;
    }
    // Only the start of the file is kept, so only the start is read: a multi-GB log must not freeze the app (CB-A4).
    try {
      const content = (await file.slice(0, 3_000_000).text()).slice(0, 750_000);
      // Pictures, Word files and other binary files decode to gibberish with zero characters in it.
      if (content.includes("\0")) setAttachNote(`${file.name} can't be read. Attach a PDF or a text file. For a Word document, save it as PDF first.`);
      else if (content.trim()) setAttachment({ name: file.name, content });
      else setAttachNote(`${file.name} is empty, so there's nothing to attach.`);
    } catch {
      setAttachNote(`Couldn't read ${file.name}.`);
    }
  };

  /** Files dropped or pasted. False when there were none, so a text drop or paste goes its normal way. */
  const takeFiles = (files: FileList | undefined): boolean => {
    const [file, ...more] = files ?? [];
    if (!file) return false;
    if (props.mode === "delegate") setAttachNote("Files can be attached in Chat. For a task, put the file in the folder the task works in.");
    else if (more.length > 0) setAttachNote("One file at a time, please. To ask about several, put them in a folder and tick Use my folder.");
    else void attachFile(file);
    return true;
  };
  const takeFilesRef = useRef(takeFiles);
  takeFilesRef.current = takeFiles;
  const [dropping, setDropping] = useState(false);
  // The whole window takes a file, so nobody has to aim, and a near miss doesn't replace the page with the file.
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      const blocked = document.querySelector("dialog[open]") !== null;
      e.dataTransfer.dropEffect = blocked ? "none" : "copy";
      setDropping(!blocked);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDropping(false);
    };
    const drop = (e: DragEvent) => {
      setDropping(false);
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (document.querySelector("dialog[open]") === null) takeFilesRef.current(e.dataTransfer.files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);

  const readTables = async () => {
    const file = pdfRef.current;
    if (!file || readingRef.current) return;
    readingRef.current = true;
    const stop = new AbortController();
    ocrRef.current = stop;
    setOcrStop(stop);
    setAttachNote(null);
    setReadingFile(`Reading tables in ${file.name}…`);
    try {
      const doc = await ocrDocument(file, (done, total, model) => setReadingFile(`Reading tables in ${file.name} with ${model}: ${done} of ${total}`), stop.signal, "table");
      if (doc) {
        setAttachment({ name: file.name, content: doc.text });
        setAttachNote("Tables added from the page images. Numbers marked (?) aren't in the page's own text, so check those.");
      }
    } catch (err) {
      setAttachNote(err instanceof ApiError ? err.message : "Couldn't read the tables.");
    } finally {
      readingRef.current = false;
      ocrRef.current = null;
      setOcrStop(null);
      setReadingFile(null);
    }
  };

  const submit = async (content: string) => {
    const trimmed = content.trim();
    if (!trimmed || streaming || blockedReason) return;
    if (props.mode === "delegate" && !props.workspaceId) return props.onOpenWorkspaces();
    const attached = attachment ?? undefined;
    setText("");
    setAttachment(null);
    requestAnimationFrame(autosize);
    setPinned(true);
    const ok = props.mode === "delegate" ? await props.onDelegate(trimmed) : await props.onSend(trimmed, attached);
    if (!ok) {
      setText(trimmed);
      if (attached) setAttachment(attached);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submit(text);
    }
  };

  const ready = readiness({
    mode: props.mode,
    writingMode: props.writingMode,
    hasAttachment: attachment !== null || (props.mode === "chat" && thread.document !== null && props.writingMode === "academic_ieee"),
    largerModel: attachment !== null ? props.largerModel : null,
    groundInFolder: props.groundInWorkspace,
    folder: props.folderState,
    folders: props.workspaces.length,
    webResearch: props.webResearch,
    reading: readingFile !== null,
    draft: text,
  });
  const onReadinessAction = (a: ReadinessAction) => {
    if (a === "attach") pickFile();
    else if (a === "use-larger-model") props.onUseLargerModel();
    else if (a === "prepare-folder") props.onPrepareFolder();
    else if (a === "use-folder") props.onGroundInWorkspaceChange(true);
    else props.onUseNotesFolder();
  };

  const lastUserContent = [...messages].reverse().find((m) => m.role === "user")?.content ?? null;
  const isEmpty = messages.length === 0 && !streaming && thread.load.status !== "loading";
  const ledger = thread.conversation?.ledger ?? null;

  return (
    <section className="thread" aria-label="Conversation">
      <div className={`thread__scroll${isEmpty ? " thread__scroll--home" : ""}`} ref={scrollRef} onScroll={onScroll}>
        {isEmpty && thread.load.status !== "error" ? props.renderHome(fillComposer, { pickFile }) : null}
        <div className="thread__inner">
          {thread.load.status === "error" ? (
            <div className="turn__error" role="alert">
              <p>{thread.load.message}</p>
              <button type="button" className="btn" onClick={props.onRetryLoad}>
                Retry
              </button>
            </div>
          ) : null}

          {thread.conversation && !isEmpty ? <h1 className="thread__title">{thread.conversation.title}</h1> : null}

          {ledger && ledger.compactedCount > 0 ? (
            <details className="receipt">
              <summary>
                <span title="Long chats are shortened so the model keeps up. This is what it still remembers from earlier">
                  Summary of earlier messages ({ledger.compactedCount})
                </span>
              </summary>
              <div className="receipt__body">
                {ledger.goal ? <div><strong>Goal:</strong> {ledger.goal}</div> : null}
                {ledger.constraints.length > 0 ? <div><strong>Constraints:</strong> {ledger.constraints.join(" · ")}</div> : null}
                {ledger.verifiedFacts.length > 0 ? <div><strong>Verified facts:</strong> {ledger.verifiedFacts.join(" · ")}</div> : null}
              </div>
            </details>
          ) : null}

          {messages.map((m, i) => (
            <Turn
              key={m.id}
              message={m}
              found={m.id === foundId}
              onRetry={m.status === "error" && i === messages.length - 1 && lastUserContent && !streaming ? () => void submit(lastUserContent) : null}
              prompt={promptFor.get(m.id) ?? null}
              onPin={onPin}
              onLookUp={props.onLookUp}
            />
          ))}
          {thread.notice ? (
            <div className="notice" role="status">
              <p>⚠ {thread.notice}</p>
            </div>
          ) : null}
          <DraftTurn thread={thread} status={status} />

          {thread.sendError ? (
            <div className="turn__error" role="alert">
              <p>{thread.sendError}</p>
              <button type="button" className="btn btn--quiet" onClick={props.onDismissError}>
                Dismiss
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <footer className="composer" style={{ position: "relative" }}>
        {!pinned && !isEmpty ? (
          <button
            type="button"
            className="btn jump-latest"
            onClick={() => {
              setPinned(true);
              const el = scrollRef.current;
              if (el) el.scrollTop = el.scrollHeight;
            }}
          >
            Jump to latest ↓
          </button>
        ) : null}
        {props.blockedReason ? (
          <div className="notice" role="status" style={{ maxInlineSize: "var(--measure)", marginInline: "auto", marginBlockEnd: "var(--s-2)" }}>
            <p>{props.blockedReason}</p>
            <button type="button" className="btn" onClick={props.onOpenEngines}>
              {props.blockedActionLabel ?? "Set up"}
            </button>
          </div>
        ) : null}
        {props.queuedText !== null ? (
          <div className="notice notice--ok" role="status" style={{ maxInlineSize: "var(--measure)", marginInline: "auto", marginBlockEnd: "var(--s-2)" }}>
            <p>Waiting to send: “{props.queuedText.length > 80 ? `${props.queuedText.slice(0, 80)}…` : props.queuedText}”. It goes out when the model is ready.</p>
            <button type="button" className="btn" onClick={props.onEditQueued}>
              Edit
            </button>
          </div>
        ) : null}
        <div className="composer__box" data-dropping={dropping || undefined}>
          {dropping ? <p className="composer__drop">Drop the file to attach it</p> : null}
          {readingFile ? (
            <div className="attachment-bar" role="status">
              <span className="pill" title={readingFile}>
                <span className="pill__name">{readingFile}</span>
              </span>
              {ocrStop ? (
                <button type="button" className="btn btn--quiet" onClick={() => ocrStop.abort()}>
                  Stop
                </button>
              ) : null}
            </div>
          ) : null}
          {attachNote ? (
            <div className="attachment-bar" role="status">
              <span className="attachment-bar__text">{attachNote}</span>
              {attachAction ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    if (attachAction === "get-image-model") props.onGetImageModel();
                    else if (attachAction === "read-tables") void readTables();
                    else props.onOpenWorkspaces();
                    setAttachAction(null);
                  }}
                >
                  {ATTACH_ACTION_LABELS[attachAction]}
                </button>
              ) : null}
              <button type="button" className="btn btn--quiet" onClick={() => (setAttachNote(null), setAttachAction(null))} aria-label="Dismiss note">
                ✕
              </button>
            </div>
          ) : null}
          {attachment ? (
            <div className="attachment-bar">
              <span className="pill pill--accent" title={attachment.name}>
                📄 <span className="pill__name">{attachment.name}</span> · {(attachment.content.length / 1024).toFixed(1)} KB
                {thread.document ? ` (replaces ${thread.document.name})` : ""}
              </span>
              <button type="button" className="btn btn--quiet" onClick={() => setAttachment(null)} aria-label="Remove attached file" title="Remove this file">
                ✕
              </button>
            </div>
          ) : null}
          {props.mode === "chat" && thread.document && !attachment ? (
            <div className="attachment-bar">
              <span className="pill pill--accent" title="Every message here can use this document. Its text is saved on this computer with the conversation, and deleted with it.">
                📄 <span className="pill__name">{thread.document.name}</span> · still attached
              </span>
              <button type="button" className="btn btn--quiet" onClick={props.onRemoveDocument} disabled={streaming} aria-label={`Stop using ${thread.document.name}`} title="Stop using this document">
                ✕
              </button>
            </div>
          ) : null}
          {ready ? (
            <div className="attachment-bar" role="note">
              <span className="attachment-bar__text">{ready.message}</span>
              {/* "Choose a folder…" is already in the row below, so the line offers only the one-click folder. */}
              {ready.actions.map((a) => (
                <button key={a} type="button" className="btn" onClick={() => onReadinessAction(a)}>
                  {READINESS_LABELS[a]}
                </button>
              ))}
            </div>
          ) : null}
          <label className="sr-only" htmlFor="composer-input">
            Message
          </label>
          <textarea
            id="composer-input"
            ref={inputRef}
            rows={1}
            value={text}
            placeholder={
              props.mode === "delegate"
                ? props.gmailConnected
                  ? "Describe a task, e.g. 'Sort today's unread mail and draft replies to anything urgent'"
                  : "Describe a task for the AI to plan and carry out in your folder"
                : "Ask anything, or attach a PDF to summarise"
            }
            onChange={(e) => {
              setText(e.target.value);
              autosize();
            }}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              // Word and Excel put a picture beside copied text; then the text is what was meant.
              if (e.clipboardData.getData("text/plain") === "" && takeFiles(e.clipboardData.files)) e.preventDefault();
            }}
          />
          <div className="composer__row">
            <div className="mode-switch" role="group" aria-label="Mode">
              <button type="button" aria-pressed={props.mode === "chat"} onClick={() => props.onModeChange("chat")}>
                Chat
              </button>
              <button type="button" aria-pressed={props.mode === "delegate"} onClick={() => props.onModeChange("delegate")} title={`Plan and carry out a task (${modKey}+Shift+D)`}>
                Delegate
              </button>
            </div>

            {props.mode === "delegate" ? (
              props.workspaces.length ? (
                <span className="composer__group">
                  <label className="sr-only" htmlFor="ws-select">
                    Folder
                  </label>
                  <select id="ws-select" value={props.workspaceId ?? ""} onChange={(e) => props.onWorkspaceChange(e.target.value)}>
                    {props.workspaces.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                        {w.readOnly ? " (read-only)" : ""}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="btn btn--quiet" onClick={props.onOpenWorkspaces}>
                    Manage folders…
                  </button>
                  <button
                    type="button"
                    className="btn btn--quiet"
                    onClick={props.onOpenTaskModels}
                    title={props.stepModel ? `Steps run on ${props.stepModel}. Choose a faster model for task steps, and a bigger one for steps that fail.` : "Choose a faster model for task steps, and a bigger one for steps that fail"}
                  >
                    <span className="btn__label">{props.stepModel ? `Steps on ${props.stepModel}` : "Models for task steps…"}</span>
                  </button>
                </span>
              ) : (
                <button type="button" className="btn btn--quiet" onClick={props.onOpenWorkspaces}>
                  Choose a folder…
                </button>
              )
            ) : null}
            {props.mode === "delegate" ? (
              <label
                className="toggle"
                title="New tasks may search academic papers, preprints and Wikipedia, and open web pages. Each search and page asks you first, showing exactly what goes out. Expect one OK per search or page, unless you approve the plan's searches together."
              >
                <input type="checkbox" checked={props.webResearch} onChange={(e) => props.onWebResearchChange(e.target.checked)} />
                Allow web research (asks before each search)
              </label>
            ) : null}
            {props.mode === "delegate" && props.onOpenSchedules ? (
              <button
                type="button"
                className="btn btn--quiet"
                onClick={() => props.onOpenSchedules?.(text)}
                title="Save this task to start on its own at a set time, for example every weekday at 08:00"
              >
                Repeat on a schedule…
              </button>
            ) : null}
            {props.mode === "delegate" ? null : (
              <>
                <div className="mode-switch" role="group" aria-label="Thinking">
                  {EFFORT_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={props.effort === opt.id}
                      onClick={() => props.onEffortChange(opt.id)}
                      title={opt.hint}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {props.workspaces.length > 0 ? (
                  <span className="composer__group">
                    <label className="toggle" title="Answer using your files in the chosen folder, and point to where each fact came from.">
                      <input
                        type="checkbox"
                        checked={props.groundInWorkspace}
                        onChange={(e) => props.onGroundInWorkspaceChange(e.target.checked)}
                      />
                      Use my folder
                    </label>
                    {props.groundInWorkspace ? (
                      <select
                        aria-label="Folder to use"
                        value={props.workspaceId ?? ""}
                        onChange={(e) => props.onWorkspaceChange(e.target.value)}
                      >
                        {props.workspaces.map((w) => (
                          <option key={w.id} value={w.id}>
                            {w.name}
                          </option>
                        ))}
                      </select>
                    ) : null}
                  </span>
                ) : null}
                <span className="composer__group">
                  <select
                    aria-label="Writing style"
                    className="composer__style"
                    title="Academic: cites only your own sources (a PDF you attach, or your folder with Use my folder) as numbered references [1], IEEE style, and checks every citation after the reply."
                    value={props.writingMode}
                    onChange={(e) => props.onWritingModeChange(e.target.value === "academic_ieee" ? "academic_ieee" : "normal")}
                  >
                    <option value="normal">Normal style</option>
                    <option value="academic_ieee">Academic, numbered citations [1]</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn--quiet"
                    onClick={pickFile}
                    title="Attach a PDF, text, code, log or CSV file (large files are read in parts). You can also drop a file on the window or paste it"
                    disabled={readingFile !== null}
                  >
                    📎 Attach file
                  </button>
                </span>
              </>
            )}

            <input
              ref={fileInputRef}
              type="file"
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              accept=".pdf,.txt,.md,.json,.csv,.ts,.tsx,.js,.py,.sql,.log,.yaml,.yml,.xml,.html"
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void attachFile(file);
              }}
            />
            <span className="composer__send">
              <span className="composer__hint">
                <kbd>Enter</kbd> to {props.mode === "delegate" ? "plan" : "send"}
              </span>
              {streaming ? (
                <button type="button" className="btn" onClick={props.onStop} aria-keyshortcuts="Escape">
                  Stop <kbd>Esc</kbd>
                </button>
              ) : (
                <button type="button" className="btn btn--primary" disabled={!text.trim() || blockedReason !== null} onClick={() => void submit(text)}>
                  {props.mode === "delegate" ? "Plan task" : "Send"}
                </button>
              )}
            </span>
          </div>
        </div>
        <span className="sr-only" aria-live="polite">
          {streaming ? "" : messages.at(-1)?.role === "assistant" ? "Reply finished" : ""}
        </span>
      </footer>
      <PinCaseDialog target={pinTarget} onClose={closePin} />
    </section>
  );
}

export { modKey };
