import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { addDays, localDay, type MakeQuizBody, type ProviderId, type QuizItem, type QuizMark, type QuizOverview } from "@co/core";
import { ApiError, api, streamQuiz } from "../api/client.ts";
import { useArmed, useModalDialog } from "../lib/hooks.ts";
import { deckLine, rememberedLine, sessionLine, shuffledChoices } from "../lib/quiz-view.ts";
import { decodeTextFile } from "../lib/typed-text.ts";
import { NeedsModel } from "./NeedsModel.tsx";
import { TwoStepLabel } from "./TwoStepLabel.tsx";

interface Props {
  readonly open: boolean;
  /** The document attached to the chat on screen. */
  readonly chatDocument: { readonly conversationId: string; readonly name: string } | null;
  readonly selection: { readonly provider: ProviderId; readonly model: string } | null;
  readonly onGetModel: () => void;
  readonly onClose: () => void;
}

type Source = { readonly name: string; readonly document: MakeQuizBody["document"] };
interface Session {
  readonly items: readonly QuizItem[];
  readonly at: number;
  readonly marks: readonly QuizMark[];
  readonly shown: boolean;
  readonly choices: readonly string[] | null;
  /** The answer the user picked from the choices. */
  readonly picked: string | null;
}

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;
const row = { display: "flex", gap: "var(--s-2)", flexWrap: "wrap", alignItems: "center" } as const;
const COUNTS = [5, 8, 12, 20] as const;
const MAX_CHARS = 800_000;
const MARKS: readonly { readonly id: QuizMark; readonly label: string; readonly title: string }[] = [
  { id: "knew", label: "I knew it", title: "Comes back later, after a longer gap" },
  { id: "partly", label: "Partly", title: "Comes back after the same gap" },
  { id: "missed", label: "I didn't know", title: "Comes back tomorrow" },
];

/** Quiz me (ADR-0033): answer from memory, compare with the document, mark yourself. The app decides when to ask again. */
export function QuizSheet({ open, chatDocument, selection, onGetModel, onClose }: Props) {
  const ref = useModalDialog(open, onClose);
  const [overview, setOverview] = useState<QuizOverview | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [count, setCount] = useState<number>(8);
  const [until, setUntil] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const saving = useRef(false);
  const answerRef = useRef<HTMLDivElement>(null);
  const { armed, arm, disarm, confirmable } = useArmed();
  const today = localDay(new Date());

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      setOverview(await api.quizzes());
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (open) {
      setNote(null);
      setError(null);
      void load();
    } else {
      abortRef.current?.abort();
      setSession(null);
      setSource(null);
      setTyped("");
    }
  }, [open, load]);

  const fail = (err: unknown, message: string) => setError(err instanceof ApiError ? err.message : message);

  const openFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || busy) return;
    setError(null);
    setNote(null);
    setBusy(`Opening ${file.name}…`);
    try {
      const content = /\.pdf$/i.test(file.name) ? (await api.extractDocument(file)).text : decodeTextFile(new Uint8Array(await file.slice(0, 3_000_000).arrayBuffer()));
      if (content.includes("\0") || !content.trim()) return setError(`${file.name} has no text that can be read. For a scanned PDF, attach it in chat first, then make the quiz from there.`);
      if (content.length > MAX_CHARS) setNote(`${file.name} is long, so the questions come from its first ${MAX_CHARS.toLocaleString("en-US")} characters.`);
      setSource({ name: file.name, document: { name: file.name.slice(0, 200), content: content.slice(0, MAX_CHARS) } });
    } catch (err) {
      fail(err, `Couldn't open ${file.name}.`);
    } finally {
      setBusy(null);
    }
  };

  const start = async (deck?: string) => {
    setError(null);
    try {
      const { items } = await api.quizQuestions(deck);
      if (items.length === 0) return void load();
      setTyped("");
      setSession({ items, at: 0, marks: [], shown: false, choices: null, picked: null });
    } catch (err) {
      fail(err, "Couldn't open the questions.");
    }
  };

  const make = async () => {
    if (!source || !selection || busy) return;
    const stop = new AbortController();
    abortRef.current = stop;
    setBusy("Reading the document…");
    setError(null);
    setNote(null);
    let deckId: string | null = null;
    try {
      await streamQuiz(
        { document: source.document, provider: selection.provider, model: selection.model, questions: count, ...(until ? { until } : {}) },
        (ev) => {
          if (ev.type === "progress") setBusy(`Writing question ${ev.made + 1} of ${ev.wanted}…`);
          else if (ev.type === "error") setError(ev.message);
          else {
            deckId = ev.deckId;
            if (ev.made < ev.wanted) setNote(`Made ${ev.made} of ${ev.wanted} questions. ${ev.engineStopped ? "The model stopped answering before the rest were written." : "The others couldn't be matched to the document, so they were left out."}`);
          }
        },
        stop.signal,
      );
      if (stop.signal.aborted || deckId === null) return;
      setSource(null);
      setUntil("");
      await start(deckId);
    } catch (err) {
      if (!stop.signal.aborted) fail(err, "Making the quiz failed.");
    } finally {
      if (abortRef.current === stop) abortRef.current = null;
      setBusy(null);
    }
  };

  const item = session?.items[session.at] ?? null;
  const reveal = (picked: string | null) => {
    setSession((s) => (s ? { ...s, shown: true, picked } : s));
    requestAnimationFrame(() => answerRef.current?.focus());
  };
  const next = (mark: QuizMark | null) => {
    setTyped("");
    disarm();
    setSession((s) => (s ? { ...s, at: s.at + 1, marks: mark ? [...s.marks, mark] : s.marks, shown: false, choices: null, picked: null } : s));
  };
  const answerItem = async (action: () => Promise<unknown>, mark: QuizMark | null) => {
    if (saving.current) return;
    saving.current = true;
    setError(null);
    try {
      await action();
      next(mark);
    } catch (err) {
      fail(err, "Couldn't save that.");
    } finally {
      saving.current = false;
    }
  };
  const removeDeck = async (id: string) => {
    if (!confirmable(id)) return arm(id);
    disarm();
    try {
      await api.removeQuiz(id);
    } catch (err) {
      fail(err, "Couldn't remove that quiz.");
    }
    void load();
  };
  const leave = () => {
    setSession(null);
    setNote(null);
    void load();
  };

  return (
    <dialog ref={ref} className="sheet" aria-labelledby="quiz-title" style={{ inlineSize: "min(720px, calc(100vw - 32px))" }}>
      {open ? (
        <div className="panel">
          <div className="panel__head">
            <div>
              <h2 id="quiz-title">Quiz me</h2>
              <p style={{ ...hint, marginBlockStart: "var(--s-1)" }}>Answer from memory, then compare with the document. What you miss comes back soon, what you know comes back later.</p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>

          <div className="panel__body" style={{ display: "grid", gap: "var(--s-3)" }}>
            {note ? (
              <p style={hint} role="status">
                {note}
              </p>
            ) : null}

            {session && item ? (
              <>
                <p style={hint} className="num">
                  Question {session.at + 1} of {session.items.length} · {item.deckTitle}
                </p>
                <h3 style={{ margin: 0, overflowWrap: "anywhere" }}>{item.question}</h3>
                {!session.shown ? (
                  session.choices ? (
                    <div style={{ display: "grid", gap: "var(--s-2)" }} role="group" aria-label="Choose an answer">
                      {session.choices.map((c) => (
                        <button key={c} type="button" className="btn" style={{ whiteSpace: "normal", textAlign: "start", justifyContent: "flex-start", overflowWrap: "anywhere" }} onClick={() => reveal(c)}>
                          {c}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <>
                      <div className="field">
                        <label htmlFor="quiz-answer">Your answer</label>
                        <textarea
                          key={item.id}
                          id="quiz-answer"
                          autoFocus
                          rows={2}
                          value={typed}
                          onChange={(e) => setTyped(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                            e.preventDefault();
                            reveal(null);
                          }}
                        />
                      </div>
                      <div style={row}>
                        <button type="button" className="btn btn--primary" onClick={() => reveal(null)}>
                          Show the answer
                        </button>
                        {item.wrong.length ? (
                          <button type="button" className="btn btn--quiet" title="Easier, but typing it from memory helps you remember more" onClick={() => setSession({ ...session, choices: shuffledChoices(item) })}>
                            Give me choices
                          </button>
                        ) : null}
                      </div>
                    </>
                  )
                ) : (
                  <>
                    <div ref={answerRef} tabIndex={-1} style={{ display: "grid", gap: "var(--s-2)", overflowWrap: "anywhere", outline: "none" }}>
                      {session.picked !== null ? (
                        <p style={{ margin: 0 }}>
                          You chose: {session.picked} {session.picked === item.answer ? "✓ Right" : "✗ Not this one"}
                        </p>
                      ) : typed.trim() ? (
                        <p style={{ margin: 0 }}>You wrote: {typed}</p>
                      ) : null}
                      <p style={{ margin: 0 }}>
                        <strong>Answer:</strong> {item.answer}
                      </p>
                      <blockquote style={{ margin: 0, paddingInlineStart: "var(--s-3)", borderInlineStart: "2px solid var(--hairline-strong)" }}>
                        {item.quote}
                        <footer style={hint}>
                          From {item.deckTitle}
                          {item.page !== null ? `, page ${item.page}` : ""}
                        </footer>
                      </blockquote>
                      <p style={hint}>The AI wrote the question and answer. The quote is the document's own text, so trust that if they differ.</p>
                    </div>
                    <div style={row} role="group" aria-label="How did it go?">
                      {MARKS.map((m) => (
                        <button key={m.id} type="button" className="btn" title={m.title} onClick={() => void answerItem(() => api.markQuestion(item.id, m.id), m.id)}>
                          {m.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={armed === item.id ? "btn btn--danger" : "btn btn--quiet"}
                        style={{ marginInlineStart: "auto" }}
                        aria-label={armed === item.id ? "Confirm: remove this question" : "Remove this question"}
                        onClick={() => (confirmable(item.id) ? void answerItem(() => api.removeQuestion(item.id), null) : arm(item.id))}
                      >
                        <TwoStepLabel armed={armed === item.id} idle="Bad question" confirm="Confirm remove" />
                      </button>
                    </div>
                  </>
                )}
                <div>
                  <button type="button" className="btn btn--quiet" onClick={leave}>
                    Stop for now
                  </button>
                </div>
              </>
            ) : session ? (
              <>
                <p style={{ margin: 0 }} role="status">
                  Done. {session.marks.length ? sessionLine(session.marks) : ""}
                </p>
                <div>
                  <button type="button" className="btn btn--primary" autoFocus onClick={leave}>
                    Back to your quizzes
                  </button>
                </div>
              </>
            ) : (
              <>
                {overview && overview.today > 0 ? (
                  <div style={row}>
                    <button type="button" className="btn btn--primary" onClick={() => void start()} disabled={busy !== null}>
                      Answer {overview.today} question{overview.today === 1 ? "" : "s"} due today
                    </button>
                    {overview.later > 0 ? <span style={hint}>{overview.later} more can wait for another day</span> : null}
                  </div>
                ) : null}

                <div className="field">
                  <strong>New quiz</strong>
                  <div style={row}>
                    <label className="btn btn--quiet">
                      {source ? "Open another file…" : "Open a PDF or text file…"}
                      <input type="file" accept=".pdf,.txt,.md,.markdown,.tex" className="sr-only" disabled={busy !== null} onChange={(e) => void openFile(e)} />
                    </label>
                    {chatDocument ? (
                      <button type="button" className="btn btn--quiet" disabled={busy !== null} aria-pressed={source?.name === chatDocument.name} onClick={() => setSource({ name: chatDocument.name, document: { conversationId: chatDocument.conversationId } })}>
                        <span className="btn__label">Use {chatDocument.name} from this chat</span>
                      </button>
                    ) : null}
                  </div>
                </div>
                {source ? (
                  <>
                    <p style={{ margin: 0, overflowWrap: "anywhere" }}>📄 {source.name}</p>
                    <div className="inline-form">
                      <label htmlFor="quiz-count">Questions</label>
                      <select id="quiz-count" value={count} disabled={busy !== null} onChange={(e) => setCount(Number(e.target.value))}>
                        {COUNTS.map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                      <label htmlFor="quiz-until">Know it by (optional)</label>
                      <input id="quiz-until" type="date" min={addDays(today, 1)} value={until} disabled={busy !== null} onChange={(e) => setUntil(e.target.value)} />
                    </div>
                    {selection ? (
                      <div>
                        <button type="button" className="btn btn--primary" disabled={busy !== null} onClick={() => void make()}>
                          Make the quiz
                        </button>
                      </div>
                    ) : (
                      <NeedsModel onGetModel={onGetModel} />
                    )}
                  </>
                ) : null}
                {busy ? (
                  <p style={hint} role="status">
                    {busy}{" "}
                    {abortRef.current ? (
                      <button type="button" className="btn btn--quiet" onClick={() => abortRef.current?.abort()}>
                        Stop
                      </button>
                    ) : null}
                  </p>
                ) : null}

                {loadFailed ? (
                  <p style={hint} role="alert">
                    Couldn't load your quizzes.{" "}
                    <button type="button" className="btn btn--quiet" onClick={() => void load()}>
                      Try again
                    </button>
                  </p>
                ) : overview?.decks.length ? (
                  <section style={{ display: "grid", gap: "var(--s-2)" }} aria-label="Your quizzes">
                    <strong>Your quizzes</strong>
                    {rememberedLine(overview) ? <p style={hint}>{rememberedLine(overview)}</p> : null}
                    <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--s-3)" }}>
                      {overview.decks.map((d) => (
                        <li key={d.id} style={{ ...row, justifyContent: "space-between" }}>
                          <span style={{ minInlineSize: 0, overflowWrap: "anywhere" }}>
                            {d.title}
                            <span style={{ ...hint, display: "block" }}>{deckLine(d, today)}</span>
                          </span>
                          <span style={row}>
                            {d.due > 0 ? (
                              <button type="button" className="btn" aria-label={`Answer ${d.title}`} disabled={busy !== null} onClick={() => void start(d.id)}>
                                Answer
                              </button>
                            ) : null}
                            <button type="button" className={armed === d.id ? "btn btn--danger" : "btn btn--quiet"} aria-label={armed === d.id ? `Confirm: remove ${d.title}` : `Remove ${d.title}`} onClick={() => void removeDeck(d.id)}>
                              <TwoStepLabel armed={armed === d.id} idle="Remove" confirm="Confirm remove" />
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : overview && !source ? (
                  <p style={hint}>No quizzes yet. Open a document to make the first one.</p>
                ) : null}
              </>
            )}

            {error ? (
              <p role="alert" style={{ ...hint, color: "var(--danger)", overflowWrap: "anywhere" }}>
                {error}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
