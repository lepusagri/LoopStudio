import { useEffect, useState } from 'react';
import { t } from './i18n';
import { loadBuiltins, loadPresets, nativeText, roleName, type Preset } from './sound';
import {
  startUsbAudio,
  stopUsbAudio,
  usbAudioDevices,
  usbAudioStatus,
  type UsbAudioOptions,
  type UsbAudioStatus,
} from './usbAudio';

/** Buffer presets: packets per transfer (8 = 1 ms at high speed) and transfers in flight. */
const buffers: { id: string; label: string; packets: number; transfers: number }[] = [
  { id: 'small', label: 'small · 0.5 ms × 2', packets: 4, transfers: 2 },
  { id: 'medium', label: 'medium · 1 ms × 3', packets: 8, transfers: 3 },
  { id: 'fine', label: 'fine · 0.5 ms × 6', packets: 4, transfers: 6 },
  { id: 'large', label: 'large · 2 ms × 4', packets: 16, transfers: 4 },
];

/** Why the driver did not get a real-time thread, with what AAudio gave. */
function realtimeWhy(status: UsbAudioStatus): string {
  const reasons: Record<number, () => string> = {
    1: () => t('Real time: AAudio is missing.'),
    2: () => t('Real time: no AAudio stream could be opened.'),
    3: () => t('Real time: the AAudio stream sent no callback.'),
    4: () => t('Real time: Android ran the AAudio callback without real-time priority.'),
  };
  const why = reasons[status.realtimeReason]?.() ?? t('Real time: not tried.');
  if (status.realtimePerformance < 0) return why;
  const path = status.realtimePerformance === 12 ? t('low latency') : t('normal path');
  const sharing = status.realtimeSharing === 0 ? t('exclusive') : t('shared');
  return `${why} (${path}, ${sharing}, ${t('policy {policy}', { policy: status.realtimePolicy })})`;
}

/** The cores in a bit mask, as "4–7" or "3, 5". */
function coreList(mask: number): string {
  const cores: number[] = [];
  for (let c = 0; c < 53; c++) if (Math.floor(mask / 2 ** c) % 2 === 1) cores.push(c);
  const ranges: string[] = [];
  for (let i = 0; i < cores.length;) {
    let j = i;
    while (j + 1 < cores.length && cores[j + 1] === cores[j] + 1) j++;
    ranges.push(j > i ? `${cores[i]}–${cores[j]}` : String(cores[i]));
    i = j + 1;
  }
  return ranges.join(', ');
}

/**
 * Android: the USB audio driver in the app (test). Passes an input of the USB interface
 * straight to its outputs, past Android's audio stack, and shows the driver's counters.
 */
export function UsbDirectPanel() {
  const [input, setInput] = useState<number | null>(0);
  const [gain, setGain] = useState(0.5);
  const [buffer, setBuffer] = useState('medium');
  const [info, setInfo] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<UsbAudioStatus | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  /** Effect names by kind, in the interface language. */
  const [names, setNames] = useState<Record<string, string>>({});
  /** The preset whose chain the input runs through; '' = dry. */
  const [fxPreset, setFxPreset] = useState('');
  const devices = usbAudioDevices();

  useEffect(() => {
    let cancelled = false;
    loadBuiltins()
      .then((found) => {
        if (!cancelled) setNames(Object.fromEntries(found.map((b) => [b.kind, nativeText(b.name)])));
      })
      .catch(() => undefined);
    loadPresets()
      .then((found) => {
        if (cancelled) return;
        // Guitar first: that is what this path is for.
        const sorted = [...found].sort((a, b) => (a.role === b.role ? 0 : a.role === 'guitar' ? -1 : 1));
        setPresets(sorted);
        setFxPreset((current) => current || sorted.find((p) => p.role === 'guitar')?.id || '');
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const poll = () =>
      usbAudioStatus()
        .then((found) => {
          if (!cancelled) setStatus(found);
        })
        .catch(() => undefined);
    void poll();
    const timer = window.setInterval(() => void poll(), 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  const running = !!status?.running;
  const start = async () => {
    const preset = buffers.find((item) => item.id === buffer) ?? buffers[1];
    const options: UsbAudioOptions = { packets: preset.packets, transfers: preset.transfers, gain };
    if (input !== null) options.input = input;
    const chosen = presets.find((p) => p.id === fxPreset);
    if (chosen) options.chain = chosen.chain;
    setBusy(true);
    setError('');
    try {
      setInfo(await startUsbAudio(options));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    setBusy(true);
    try {
      await stopUsbAudio();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <details className="instrument-card usb-direct">
      <summary>
        <strong>{t('USB direct (test)')}</strong>
      </summary>
      <div className="settings-fields">
        <p>
          {t(
            'Drives the USB interface itself, past Android’s audio: the chosen input goes to the interface’s outputs, through the chosen effects. Start with headphones and a low volume.',
          )}
        </p>
        <p>
          {t('Device')}: {devices.length ? devices.map((d) => d.name).join(', ') : t('No device found')}
        </p>
        <div className="audio-mode">
          {t('Input')}
          <span className="score-controls" role="radiogroup" aria-label={t('Input')}>
            {[0, 1, null].map((value) => (
              <button
                key={String(value)}
                role="radio"
                aria-checked={input === value}
                className={input === value ? 'button light' : 'button subtle'}
                disabled={running}
                onClick={() => setInput(value)}
              >
                {value === null ? t('both') : String(value + 1)}
              </button>
            ))}
          </span>
        </div>
        <label>
          {t('Effects')}
          <select value={fxPreset} disabled={running} onChange={(event) => setFxPreset(event.target.value)}>
            <option value="">{t('none (dry)')}</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {roleName(p.role)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('Volume')}
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={gain}
            disabled={running}
            onChange={(event) => setGain(Number(event.target.value))}
          />
        </label>
        <div className="audio-mode">
          {t('Buffer')}
          <span className="score-controls" role="radiogroup" aria-label={t('Buffer')}>
            {buffers.map((item) => (
              <button
                key={item.id}
                role="radio"
                aria-checked={buffer === item.id}
                className={buffer === item.id ? 'button light' : 'button subtle'}
                disabled={running}
                onClick={() => setBuffer(item.id)}
              >
                {t(item.label)}
              </button>
            ))}
          </span>
        </div>
        <div className="audio-mode">
          <button className="button light" disabled={busy || running} onClick={() => void start()}>
            {t('Start')}
          </button>
          <button className="button subtle" disabled={busy || !running} onClick={() => void stop()}>
            {t('Stop')}
          </button>
        </div>
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        {running && status && (
          <>
            <p>
              {status.highSpeed ? 'High Speed' : 'Full Speed'} · {(status.rate / 1000).toLocaleString()} kHz ·{' '}
              {t('Out {channels} × {bits} bit', { channels: status.outputChannels, bits: status.outputBits })}{' '}
              · {t('In {channels} × {bits} bit', { channels: status.inputChannels, bits: status.inputBits })}
            </p>
            <p>
              {t('Latency ≈ {ms} ms', { ms: status.latencyMs.toFixed(1) })} ·{' '}
              {t('dropouts {n}', { n: status.underrunFrames })} ·{' '}
              {t('dropped {n}', { n: status.droppedFrames })} ·{' '}
              {t('packet errors {n}', { n: status.packetErrors })} · {t('late {n}', { n: status.late })} ·{' '}
              {t('feedback {value}', {
                value: status.feedbackPackets
                  ? status.feedback.toFixed(4)
                  : status.implicitFeedback
                    ? t('{value} from the input', { value: status.implicitFeedback.toFixed(4) })
                    : t('none'),
              })}
            </p>
            {!status.realtime && <p>{realtimeWhy(status)}</p>}
            <p>
              {t('Real time {realtime} · cores {cores} · now on {cpu} · performance hint {hint}', {
                realtime: status.realtime ? t('on') : t('off'),
                cores: coreList(status.cpuMask) || t('all'),
                cpu: status.cpu,
                hint: status.hint ? t('on') : t('off'),
              })}
            </p>
            {status.effects && (
              <p>
                {t('Effects load {mean} % (peak {peak} %)', {
                  mean: status.loadMean.toFixed(0),
                  peak: status.loadPeak.toFixed(0),
                })}
              </p>
            )}
            {status.effects && status.links.length > 0 && (
              <ul className="usb-direct-links">
                {status.links.map((link, i) => (
                  <li key={i}>
                    {names[link.kind] ?? link.kind}:{' '}
                    {t('{mean} % (peak {peak} %)', {
                      mean: link.loadMean.toFixed(1),
                      peak: link.loadPeak.toFixed(0),
                    })}
                  </li>
                ))}
              </ul>
            )}
            {info && <p className="usb-direct-info">{info}</p>}
          </>
        )}
      </div>
    </details>
  );
}
