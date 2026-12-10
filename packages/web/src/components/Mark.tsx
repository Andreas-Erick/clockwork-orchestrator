/** The 16px Dispatch Dial glyph (from the /logo-polish studio). Decorative. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M10.9 10.9A4.2 4.2 0 1 1 10.9 5.1" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <rect x="7" y="7" width="5.5" height="2" rx="1" fill="var(--accent)" />
      <circle cx="7.8" cy="8" r="1.7" fill="var(--accent)" />
    </svg>
  );
}
