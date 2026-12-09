import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft } from 'lucide-react';
import type { NativeEngine } from './nativeEngine';
import { inputName, type AudioSettings } from './nativeAudio';
import { t } from './i18n';
import {
  CLOSE_CENTS,
  IN_TUNE_CENTS,
  REFERENCE_MAX,
  REFERENCE_MIN,
  TUNINGS,
  loadTunerPrefs,
  octaveOf,
  onTunerReading,
  pitchClass,
  saveTunerPrefs,
  setNativeTuner,
  targetFor,
  tuningById,
  type TunerPrefs,
  type TunerReading,
} from './tuner';

/** A tuning fork, for the buttons that open the tuner (lucide has none). */
export function TuningForkIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 2v8a4 4 0 0 0 8 0V2" />
      <path d="M12 14v8" />
    </svg>
  );
}

/** How long the last pitch stays on screen after the string has faded. */
const HOLD_MS = 700;

/**
 * The tuner over the whole window. The native engine listens to the chosen input before its
 * effect chain while this page is open; closing it stops the tuner (and its mute).
 */
export function TunerPage({
  engine,
  settings,
  guitarInput,
  onClose,
}: {
  engine: NativeEngine | null;
  settings: AudioSettings | null;
  guitarInput: number | null;
  onClose: () => void;
}) {
  const [prefs, setPrefs] = useState<TunerPrefs>(loadTunerPrefs);
  const [shown, setShown] = useState<{ hz: number; at: number } | null>(null);
  const [level, setLevel] = useState(-120);
  const [now, setNow] = useState(() => performance.now());
  const [string, setString] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tuning = tuningById(prefs.tuning);
  const channels = settings?.inputs.length ? settings.inputs : [0, 1];
  const input = prefs.input ?? guitarInput ?? channels[0] ?? 0;

  function change(next: Partial<TunerPrefs>) {
    setPrefs((old) => {
      const merged = { ...old, ...next };
      saveTunerPrefs(merged);
      return merged;
    });
  }

  useEffect(() => {
    if (!engine) return;
    setNativeTuner(input, prefs.mute).then(
      () => setError(null),
      (e: unknown) => setError(String(e)),
    );
    return () => {
      setNativeTuner(null, false).catch(() => {});
    };
  }, [engine, input, prefs.mute]);

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | null = null;
    onTunerReading((reading: TunerReading) => {
      setLevel(reading.levelDb);
      if (reading.hz !== null) setShown({ hz: reading.hz, at: performance.now() });
      setNow(performance.now());
    })
      .then((unlisten) => {
        if (alive) stop = unlisten;
        else unlisten();
      })
      .catch(() => {});
    return () => {
      alive = false;
      stop?.();
    };
  }, []);

  // The hold runs out even when no readings come (no input).
  useEffect(() => {
    const timer = window.setInterval(() => setNow(performance.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);

  const heard = shown !== null && now - shown.at < HOLD_MS ? shown : null;
  const target = useMemo(
    () => (heard ? targetFor(heard.hz, tuning, prefs.reference, string) : null),
    [heard, tuning, prefs.reference, string],
  );
  const cents = target ? Math.round(target.cents) : 0;
  const state = !target
    ? 'idle'
    : Math.abs(cents) <= IN_TUNE_CENTS
      ? 'in-tune'
      : Math.abs(cents) <= CLOSE_CENTS
        ? 'close'
        : 'off';
  const stateLabel =
    state === 'idle'
      ? t('Play a string')
      : state === 'in-tune'
        ? t('In tune')
        : cents < 0
          ? t('Tune up')
          : t('Tune down');
  const needle = 50 + Math.max(-50, Math.min(50, cents));
  const levelShare = Math.max(0, Math.min(1, (level + 60) / 60));

  return (
    <div className={`tuner-view state-${state}`} role="dialog" aria-label={t('Tuner')}>
      <header className="tuner-head">
        <button className="button subtle" onClick={onClose}>
          <ChevronLeft size={16} /> {t('Back')}
        </button>
        <h1 className="tuner-title">
          <TuningForkIcon size={22} /> {t('Tuner')}
        </h1>
        <div className="tuner-options">
          <label className="tuner-field">
            <span>{t('Input')}</span>
            <select value={input} onChange={(event) => change({ input: Number(event.target.value) })}>
              {channels.map((channel) => (
                <option key={channel} value={channel}>
                  {settings
                    ? inputName(settings, channel, t('Input {number}', { number: channel + 1 }))
                    : t('Input {number}', { number: channel + 1 })}
                </option>
              ))}
            </select>
            <span className="tuner-level" aria-hidden="true">
              <span style={{ width: `${levelShare * 100}%` }} />
            </span>
          </label>
          <label className="tuner-field">
            <span>{t('Tuning')}</span>
            <select
              value={tuning.id}
              onChange={(event) => {
                setString(null);
                change({ tuning: tuningById(event.target.value).id });
              }}
            >
              {TUNINGS.map((item) => (
                <option key={item.id} value={item.id}>
                  {t(item.label)}
                </option>
              ))}
            </select>
          </label>
          <div className="tuner-field">
            <span>{t('Reference A4')}</span>
            <div className="tuner-stepper">
              <button
                aria-label={t('Lower reference')}
                disabled={prefs.reference <= REFERENCE_MIN}
                onClick={() => change({ reference: prefs.reference - 1 })}
              >
                −
              </button>
              <output>{prefs.reference} Hz</output>
              <button
                aria-label={t('Raise reference')}
                disabled={prefs.reference >= REFERENCE_MAX}
                onClick={() => change({ reference: prefs.reference + 1 })}
              >
                +
              </button>
            </div>
          </div>
          <button
            className="tuner-switch"
            role="switch"
            aria-checked={prefs.mute}
            onClick={() => change({ mute: !prefs.mute })}
          >
            <span className="tuner-switch-track" aria-hidden="true" />
            {t('Mute output while tuning')}
          </button>
        </div>
      </header>

      <main className="tuner-main">
        {!engine ? (
          <p className="tuner-message">
            {t(
              'The tuner uses the native audio engine. Open a song and choose Native or ASIO under Settings → Audio.',
            )}
          </p>
        ) : error ? (
          <p className="tuner-message error">{error}</p>
        ) : null}
        <div className="tuner-note" aria-live="polite">
          <span className="tuner-note-name">{target ? pitchClass(target.midi, tuning.flats) : '–'}</span>
          <span className="tuner-note-octave">{target ? octaveOf(target.midi) : ''}</span>
        </div>
        <div className="tuner-meter">
          <div className="tuner-scale" aria-hidden="true">
            <div className="tuner-zone" />
            {Array.from({ length: 21 }, (_, i) => (
              <span
                key={i}
                className={`tuner-tick${i % 5 === 0 ? ' major' : ''}${i === 10 ? ' center' : ''}`}
                style={{ left: `${i * 5}%` }}
              />
            ))}
            {target && <div className="tuner-needle" style={{ left: `${needle}%` }} />}
          </div>
          <div className="tuner-scale-labels" aria-hidden="true">
            <span>−50 ct ♭</span>
            <span>0</span>
            <span>♯ +50 ct</span>
          </div>
        </div>
        <div className="tuner-readout">
          <span className="tuner-cents">
            {target ? `${cents > 0 ? '+' : cents < 0 ? '−' : '±'}${Math.abs(cents)} ct` : '– ct'}
          </span>
          <span className="tuner-hz">{heard ? `${heard.hz.toFixed(1)} Hz` : '– Hz'}</span>
          <span className="tuner-state">{stateLabel}</span>
        </div>
        <div className="tuner-strings">
          <span className="tuner-strings-label">
            {string === null
              ? t('Strings · tap one to tune only that string')
              : t('Tap the string again for automatic')}
          </span>
          <div className="tuner-string-row">
            {tuning.strings.map((midi, i) => (
              <button
                key={i}
                className={`tuner-string${target?.string === i ? ' active' : ''}${string === i ? ' chosen' : ''}`}
                aria-pressed={string === i}
                onClick={() => setString(string === i ? null : i)}
              >
                <strong>{pitchClass(midi, tuning.flats)}</strong>
                <small>{t('String {number}', { number: tuning.strings.length - i })}</small>
              </button>
            ))}
          </div>
        </div>
      </main>

      <footer className="tuner-foot">
        <span>{t('Listens to the input dry, before the effect chain')}</span>
        <span>{t('Runs only while this page is open')}</span>
      </footer>
    </div>
  );
}
