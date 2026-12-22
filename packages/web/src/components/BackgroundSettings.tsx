import { useEffect, useState } from "react";
import { desktop, type BackgroundSettings as Settings } from "../desktop-bridge.ts";

/** Whether scheduled tasks can run with the window closed. Only the desktop app can do this. */
export function BackgroundSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => void desktop?.getBackground().then(setSettings), []);
  if (!desktop || !settings) return null;
  const change = (patch: { keepRunning?: boolean; startAtSignIn?: boolean }) => void desktop?.setBackground(patch).then((next) => next && setSettings(next));
  return (
    <fieldset className="field" style={{ border: 0, margin: 0, padding: 0 }}>
      <legend>So they can start</legend>
      <label className="toggle toggle--block">
        <input type="checkbox" checked={settings.keepRunning} onChange={(e) => change({ keepRunning: e.target.checked })} />
        Keep Clockwork running when I close the window. It stays next to the clock on the taskbar.
      </label>
      <label className="toggle toggle--block">
        <input type="checkbox" checked={settings.startAtSignIn} onChange={(e) => change({ startAtSignIn: e.target.checked })} />
        Start Clockwork when I sign in to Windows, without opening the window.
      </label>
    </fieldset>
  );
}
