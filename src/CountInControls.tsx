import { Timer } from 'lucide-react';
import type { CountInSettings } from './countIn';

type Props = {
  settings: CountInSettings;
  /** Loop tempo in BPM, if known. */
  bpm: number | null;
  beatsPerBar: number;
  counting: boolean;
  onChange: (settings: CountInSettings) => void;
};

/** Count-in before the loop starts, using the saved loop's tempo and meter. */
export function CountInControls({ settings, bpm, beatsPerBar, counting, onChange }: Props) {
  return (
    <div className="speed-trainer">
      <label className="trainer-toggle" title="Vor dem Start im Tempo des Loops einzählen">
        <input
          type="checkbox"
          checked={settings.enabled}
          disabled={!bpm}
          onChange={(event) => onChange({ ...settings, enabled: event.target.checked })}
        />
        <Timer size={15} /> Einzähler
      </label>
      <label className="trainer-field">
        <span>Takte</span>
        <select
          value={settings.bars}
          disabled={!bpm}
          onChange={(event) => onChange({ ...settings, bars: Number(event.target.value) })}
        >
          <option value={1}>1</option>
          <option value={2}>2</option>
        </select>
      </label>
      {bpm ? (
        <span className="muted">
          {Math.round(bpm)} BPM · {beatsPerBar} Schläge pro Takt
        </span>
      ) : (
        <span className="muted">
          Tempo des Loops unbekannt: Loop speichern und im Rhythmus-Bereich eintragen oder erkennen lassen.
        </span>
      )}
      {counting && (
        <span className="trainer-status" role="status">
          Einzählen …
        </span>
      )}
    </div>
  );
}
