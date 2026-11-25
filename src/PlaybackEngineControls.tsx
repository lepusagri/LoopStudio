import { AudioLines } from 'lucide-react';
import type { EngineStatus } from './useMediaPlayer';

type Props = {
  enabled: boolean;
  status: EngineStatus;
  semitones: number;
  onEnabled: (enabled: boolean) => void;
  onSemitones: (semitones: number) => void;
};

const SEMITONES = Array.from({ length: 25 }, (_, i) => i - 12);
const label = (value: number) => (value === 0 ? 'Original' : `${value > 0 ? '+' : '−'}${Math.abs(value)} HT`);

/** Switches the audio engine (gapless loop, transposition) and sets the pitch shift. */
export function PlaybackEngineControls({ enabled, status, semitones, onEnabled, onSemitones }: Props) {
  const ready = status.state === 'ready';
  return (
    <div className="speed-trainer">
      <label
        className="trainer-toggle"
        title="Ton über die Audio-Engine: Loop ohne Lücke, Tonhöhe verschiebbar"
      >
        <input type="checkbox" checked={enabled} onChange={(event) => onEnabled(event.target.checked)} />
        <AudioLines size={15} /> Audio-Engine (Beta)
      </label>
      <label className="trainer-field" title="Tonhöhe in Halbtönen, z. B. −1 für Songs in Es-Stimmung">
        <span>Tonhöhe</span>
        <select
          value={semitones}
          disabled={!ready}
          onChange={(event) => onSemitones(Number(event.target.value))}
        >
          {SEMITONES.map((value) => (
            <option key={value} value={value}>
              {label(value)}
            </option>
          ))}
        </select>
      </label>
      <span className={status.state === 'error' ? 'engine-error' : 'muted'} role="status">
        {status.state === 'off' &&
          (enabled ? 'Keine Aufnahme geladen.' : 'Aus: Loop über den Player, Tonhöhe fest.')}
        {status.state === 'loading' && 'Aufnahme wird für die Audio-Engine vorbereitet …'}
        {status.state === 'ready' && 'Aktiv: Loop ohne Lücke, Tonhöhe verschiebbar.'}
        {status.state === 'error' && `Nicht verfügbar: ${status.message} Wiedergabe läuft über den Player.`}
      </span>
    </div>
  );
}
