import { useState } from "react";
import { ACCENTS, type Density, type Settings } from "../shared/settings.ts";
import type { ExportFormat } from "../shared/api.ts";
import { useApi } from "./hooks.ts";
import { useSettings } from "./settings.ts";
import { useEscape } from "./useEscape.ts";

// Look, desktop behaviour and backups.

type Flag = "ruledLines" | "reminders" | "quickCapture" | "closeToTray" | "startWithWindows";

const FLAGS: { key: Flag; label: string; detail: string }[] = [
  { key: "ruledLines", label: "Ruled lines", detail: "Faint lines under each column, like paper." },
  { key: "reminders", label: "Reminders", detail: "A notification when a timed todo starts." },
  { key: "quickCapture", label: "Quick add from anywhere", detail: "Ctrl + Alt + Space opens a small box over any program." },
  { key: "closeToTray", label: "Keep running in the tray", detail: "Closing the window keeps reminders and quick add working." },
  { key: "startWithWindows", label: "Start with Windows", detail: "Installed app only." },
];

export function Preferences({ onClose }: { onClose: () => void }) {
  const api = useApi();
  const { settings, update } = useSettings();
  const [saved, setSaved] = useState<string | null>(null);
  useEscape(onClose);

  async function backUp(format: ExportFormat) {
    const result = await api.exportData(format);
    if (result.ok) setSaved(`Saved to ${result.path}`);
    else if (result.error) setSaved(`Couldn't save: ${result.error}`);
  }

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="editor preferences" role="dialog" aria-modal="true" aria-label="Settings">
        <h2>Settings</h2>
        <fieldset className="swatches">
          <legend>Accent</legend>
          {ACCENTS.map((a) => (
            <label key={a} title={a}>
              <input type="radio" name="accent" aria-label={a} checked={settings.accent === a} onChange={() => update({ accent: a })} />
              <span className={`swatch ${a}`} />
            </label>
          ))}
        </fieldset>
        <label className="field">
          Spacing
          <select value={settings.density} onChange={(e) => update({ density: e.target.value as Density })}>
            <option value="comfortable">Comfortable</option>
            <option value="compact">Compact</option>
          </select>
        </label>
        {FLAGS.map(({ key, label, detail }) => (
          <label key={key} className="toggle">
            <input type="checkbox" checked={settings[key]} onChange={(e) => update({ [key]: e.target.checked } as Partial<Settings>)} />
            <span>
              {label}
              <span className="detail">{detail}</span>
            </span>
          </label>
        ))}
        <div className="backup">
          <span className="muted">Back up everything</span>
          <button type="button" onClick={() => void backUp("markdown")}>
            Markdown
          </button>
          <button type="button" onClick={() => void backUp("json")}>
            JSON
          </button>
        </div>
        {saved && <p className="hint">{saved}</p>}
        <div className="actions">
          <span className="spacer" />
          <button type="button" className="primary" onClick={onClose} autoFocus>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
