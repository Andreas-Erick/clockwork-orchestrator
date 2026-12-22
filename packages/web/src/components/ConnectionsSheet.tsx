import { useEffect, useRef, useState } from "react";
import { useModalDialog } from "../lib/hooks.ts";
import { GmailSection } from "./GmailSection.tsx";
import { LessonsSection } from "./LessonsSection.tsx";
import { TriageSection } from "./TriageSection.tsx";
import { WebResearchSection } from "./WebResearchSection.tsx";

export type ConnectionFocus = "gmail" | "web" | null;

interface Props {
  readonly open: boolean;
  /** Which section to open and scroll to (from "Connect Gmail…", a hint, or a button elsewhere). */
  readonly focus: ConnectionFocus;
  readonly onClose: () => void;
  /** Closes the sheet and starts an inbox task. */
  readonly onTryInbox: () => void;
}

/** Accounts and online sources tasks can use (onboarding audit: Gmail and web research had been hidden under folders). */
export function ConnectionsSheet({ open, focus, onClose, onTryInbox }: Props) {
  const ref = useModalDialog(open, onClose);
  const [error, setError] = useState<string | null>(null);
  const gmailRef = useRef<HTMLDivElement>(null);
  const webRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const target = focus === "gmail" ? gmailRef.current : focus === "web" ? webRef.current : null;
    target?.scrollIntoView({ block: "nearest" });
    // Keyboard users land on the section they asked for, not on Close.
    target?.querySelector<HTMLElement>("summary")?.focus();
  }, [open, focus]);


  return (
    <dialog ref={ref} className="sheet sheet--wide" aria-labelledby="connections-title" style={{ inlineSize: "min(760px, calc(100vw - 32px))" }}>
      {open ? (
        <>
          <div className="sheet__head">
            <div>
              <h2 id="connections-title" className="sheet__title">
                Connections
              </h2>
              <p style={{ margin: "var(--s-1) 0 0", fontSize: "var(--fs-small)", color: "var(--ink-2)" }}>
                Accounts, online sources, and what the AI has learned from you. Web searches, email drafts and label changes ask you first. Reading connected mail
                doesn't.
              </p>
            </div>
            <button type="button" className="btn btn--quiet" onClick={onClose}>
              Close
            </button>
          </div>
          <div className="sheet__body" style={{ display: "grid", gap: "var(--s-3)", alignContent: "start" }}>
            <div ref={gmailRef}>
              {/* Remounted per focus, so "Connect Gmail…" always opens this section expanded. */}
              <GmailSection key={`gmail-${focus ?? "none"}`} open={open} onError={setError} defaultOpen={focus === "gmail"} onTryInbox={onTryInbox} />
            </div>
            <div ref={webRef}>
              <WebResearchSection key={`web-${focus ?? "none"}`} open={open} onError={setError} defaultOpen={focus === "web"} />
            </div>
            <LessonsSection open={open} onError={setError} />
            <TriageSection open={open} onError={setError} />
            {/* Last, so it never moves the control that raised it; sticky keeps it in view. */}
            {error ? (
              <div className="turn__error sheet__alert" role="alert">
                <p>{error}</p>
                <button type="button" className="btn btn--quiet" onClick={() => setError(null)}>
                  Dismiss
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </dialog>
  );
}
