import { useEffect, useRef, useState } from "react";
import type { BenchVersion, ProviderId, Skill, WritingCase, WritingComparison } from "@co/core";
import { ApiError, streamWritingCompare } from "../api/client.ts";
import { outcomeLine } from "../lib/lab-view.ts";
import { comparisonVerdict } from "../lib/writing-view.ts";

type ModelRef = { readonly provider: ProviderId; readonly model: string };
type Side = { readonly name: string; readonly model: string; readonly switches: BenchVersion["switches"]; readonly skillId?: string };

const hint = { margin: 0, color: "var(--ink-2)", fontSize: "var(--fs-small)" } as const;
const keyOf = (m: ModelRef) => `${m.provider}|${m.model}`;
const ALL_ON: BenchVersion["switches"] = { directives: true, claimCheck: true, queryRewrite: true, wholeDocument: true, sourceThinking: true };
const SWITCHES: readonly { id: keyof BenchVersion["switches"]; label: string; hint: string }[] = [
  { id: "directives", label: "Writing guidance", hint: "The short instructions added for emails, summaries and other writing." },
  { id: "claimCheck", label: "Statement check", hint: "Compares statements with the source and rewrites those it doesn't support." },
  { id: "wholeDocument", label: "Read documents whole", hint: "Sends a document in one piece when it fits, instead of reading it in parts." },
  { id: "sourceThinking", label: "Think about documents", hint: "Lets the model think before it answers a question about a document. Not used for summaries." },
  { id: "queryRewrite", label: "Rewrite follow-ups", hint: "Turns a follow-up into a full question before searching. Single-question tests don't use it." },
];
const TONE = { ok: "pill pill--ok", danger: "pill pill--warn", muted: "pill" } as const;

/** Two versions of the app on the same tests (ADR-0024): what does one part of it actually change? */
export function VersionCompare({
  cases,
  models,
  skills,
  selection,
  onError,
  onFinished,
}: {
  readonly cases: readonly WritingCase[];
  readonly models: readonly ModelRef[];
  readonly skills: readonly Skill[];
  readonly selection: ModelRef | null;
  readonly onError: (m: string | null) => void;
  readonly onFinished: () => void;
}) {
  const first = selection ? keyOf(selection) : models[0] ? keyOf(models[0]) : "";
  const [sides, setSides] = useState<{ a: Side; b: Side }>({
    a: { name: "App as it is", model: first, switches: ALL_ON },
    b: { name: "Without the statement check", model: first, switches: { ...ALL_ON, claimCheck: false } },
  });
  const [repeats, setRepeats] = useState(3);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<WritingComparison | null>(null);
  const stopRef = useRef<AbortController | null>(null);
  useEffect(() => () => stopRef.current?.abort(), []);
  const running = progress !== null;
  const byKey = new Map(models.map((m) => [keyOf(m), m]));

  const versionOf = (s: Side): BenchVersion | null => {
    const candidate = byKey.get(s.model);
    return candidate && s.name.trim() ? { label: s.name.trim(), candidate: { provider: candidate.provider, model: candidate.model }, switches: s.switches, ...(s.skillId ? { skillId: s.skillId } : {}) } : null;
  };
  const a = versionOf(sides.a);
  const b = versionOf(sides.b);

  const start = async () => {
    if (!a || !b || running) return;
    const stop = new AbortController();
    stopRef.current = stop;
    setResult(null);
    onError(null);
    setProgress({ done: 0, total: cases.length * repeats * 2 });
    try {
      await streamWritingCompare(
        { a, b, repeats },
        (e) => {
          if (e.type === "started") setProgress({ done: 0, total: e.total });
          else if (e.type === "answer") setProgress((p) => (p ? { ...p, done: e.index + 1 } : p));
          else if (e.type === "done") setResult(e.comparison);
          else onError(e.message);
        },
        stop.signal,
      );
      onFinished();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : "The comparison failed.");
    } finally {
      stopRef.current = null;
      setProgress(null);
    }
  };

  const set = (side: "a" | "b", patch: Partial<Side>) => setSides((cur) => ({ ...cur, [side]: { ...cur[side], ...patch } }));
  const verdict = result ? comparisonVerdict(result) : null;
  return (
    <>
      <p style={hint}>
        Runs your writing tests through the app itself, twice, with some parts switched off on one side. That shows what a part is worth, which testing
        a model on its own can't. {cases.length < 6 ? `You have ${cases.length} tests; a verdict needs at least 6.` : ""}
      </p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 280px), 1fr))", gap: "var(--s-3)" }}>
        {(["a", "b"] as const).map((side) => (
          <fieldset key={side} disabled={running} style={{ border: "1px solid var(--hairline)", borderRadius: "var(--r-sm)", padding: "var(--s-3)", display: "grid", gap: "var(--s-2)", minInlineSize: 0 }}>
            <legend>{side === "a" ? "First version" : "Second version"}</legend>
            <label className="field">
              <span>Name</span>
              <input value={sides[side].name} maxLength={60} onChange={(e) => set(side, { name: e.target.value })} />
            </label>
            <label className="field">
              <span>Model</span>
              <select value={sides[side].model} onChange={(e) => set(side, { model: e.target.value })}>
                {models.map((m) => (
                  <option key={keyOf(m)} value={keyOf(m)}>
                    {m.model}
                  </option>
                ))}
              </select>
            </label>
            {skills.length ? (
              <label className="field" title="Choose a skill on one side only to see what it changes.">
                <span>Skill</span>
                <select value={sides[side].skillId ?? ""} onChange={(e) => set(side, { skillId: e.target.value })}>
                  <option value="">None</option>
                  {skills.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {SWITCHES.map((s) => (
              <label key={s.id} className="toggle" title={s.hint}>
                <input type="checkbox" checked={sides[side].switches[s.id]} onChange={(e) => set(side, { switches: { ...sides[side].switches, [s.id]: e.target.checked } })} />
                {s.label}
              </label>
            ))}
          </fieldset>
        ))}
      </div>
      <div style={{ display: "flex", gap: "var(--s-2)", alignItems: "end", flexWrap: "wrap" }}>
        <label className="field" title="Answers to the same question vary, so several answers per test make the result more exact.">
          <span>Answers per test</span>
          <select value={repeats} disabled={running} onChange={(e) => setRepeats(Number(e.target.value))}>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {running ? (
          <button type="button" className="btn" onClick={() => stopRef.current?.abort()}>
            Stop
          </button>
        ) : (
          <button type="button" className="btn btn--primary" disabled={!a || !b || a.label === b.label || cases.length === 0} onClick={() => void start()}>
            Compare ({cases.length * repeats * 2} answers)
          </button>
        )}
        {progress ? (
          <span className="num" role="status">
            {progress.done} of {progress.total} answers done
          </span>
        ) : null}
      </div>
      {!a || !b ? <p style={hint}>Download a model first, then come back to compare.</p> : null}
      {a && b && !running ? <p style={hint}>Each answer can take a minute or more. Lower “Answers per test” for a quick look.</p> : null}
      {a && b && a.label === b.label ? <p style={hint}>Give the two versions different names.</p> : null}
      {result && verdict ? (
        <div role="status" style={{ display: "grid", gap: "var(--s-2)" }}>
          <span className={`${TONE[verdict.tone]} pill--wrap`} style={{ justifySelf: "start" }}>
            {verdict.label}
          </span>
          <p style={{ margin: 0, overflowWrap: "anywhere" }}>{verdict.detail}</p>
          {result.outcomes ? (
            <p style={{ margin: 0, overflowWrap: "anywhere" }}>
              Tests with facts: {result.a}: {outcomeLine(result.outcomes.a)}. {result.b}: {outcomeLine(result.outcomes.b)}.
            </p>
          ) : null}
          {result.uninformative.length ? (
            <details>
              <summary>
                {result.uninformative.length} of {result.checks} checks gave the same result every time
              </summary>
              <p style={hint}>They can't show a difference between versions. Replace them with harder ones under Writing tests.</p>
              <ul style={{ margin: 0, paddingInlineStart: "var(--s-5)" }}>
                {result.uninformative.map((u, i) => (
                  <li key={i} style={{ overflowWrap: "anywhere" }}>
                    {u.caseTitle}: {u.criterion} ({u.met ? "always passed" : "always failed"})
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
