export interface GateKeyEvent {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  /** Tag name of the element that has focus, e.g. "INPUT". */
  readonly targetTag: string;
  readonly targetEditable: boolean;
}

/**
 * Keyboard shortcuts on an approval card: A approves, E opens inline edit, D starts a denial.
 * Never fires while the user types in a field or with modifiers held.
 */
export function gateShortcut(e: GateKeyEvent): "approve" | "edit" | "deny" | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.targetEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.targetTag.toUpperCase())) return null;
  const k = e.key.toLowerCase();
  return k === "a" ? "approve" : k === "e" ? "edit" : k === "d" ? "deny" : null;
}
