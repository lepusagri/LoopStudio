import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { AudioSettings, UsbBuffer } from './nativeAudio';
import { t } from './i18n';
import { MonoSwitch, RealCabSwitch } from './MonoSwitch';
import { loadBuiltins, nativeText } from './sound';
import { usbAudioDevices, usbAudioStatus, type UsbAudioStatus } from './usbAudio';

/** The buffer presets with about the latency each gives (transfers in flight and input ring). */
const buffers: { id: UsbBuffer; label: () => string }[] = [
  { id: 'small', label: () => t('small · ≈ 1.5 ms') },
  { id: 'fine', label: () => t('fine · ≈ 3.5 ms') },
  { id: 'medium', label: () => t('medium · ≈ 4 ms') },
  { id: 'large', label: () => t('large · ≈ 10 ms') },
];

type Ahead = {
  percent: number | null;
  core: number;
  mhz: number | null;
  gaps: number;
  direct: boolean;
  around: boolean;
};

/**
 * What computing the song and the tracks ahead costs, once a second, with the switch to compare:
 * at the song's own tempo and pitch around the tempo calculation, or through it.
 */
function AheadLoad() {
  const [ahead, setAhead] = useState<Ahead | null>(null);
  useEffect(() => {
    let alive = true;
    const read = () =>
      void invoke<Ahead | null>('native_ahead_load')
        .then((next) => alive && setAhead(next))
        .catch(() => {});
    read();
    const timer = setInterval(read, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  if (!ahead) return null;
  return (
    <>
      <p role="status">
        {ahead.percent === null
          ? t('Song and tracks: load shown while playing')
          : t('Song and tracks: {load} % of one core · core {core} · {mhz} MHz · gaps {gaps} · {way}', {
              load: ahead.percent.toFixed(1),
              core: ahead.core,
              mhz: ahead.mhz ?? '–',
              gaps: ahead.gaps,
              way: ahead.around ? t('without tempo calculation') : t('with tempo calculation'),
            })}
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={ahead.direct}
          onChange={(event) => {
            const on = event.target.checked;
            setAhead({ ...ahead, direct: on });
            void invoke('native_ahead_direct', { on }).catch(() => {});
          }}
        />
        {t('Skip the tempo calculation at original tempo (trial)')}
      </label>
    </>
  );
}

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

/** The driver's state twice a second while the settings are open and `enabled`. */
export function useUsbStatus(enabled: boolean): UsbAudioStatus | null {
  const [status, setStatus] = useState<UsbAudioStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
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
  }, [enabled]);
  return enabled ? status : null;
}

type Props = {
  settings: AudioSettings;
  change: (patch: Partial<AudioSettings>) => void;
  status: UsbAudioStatus | null;
};

/**
 * USB direct (Android): the app drives the USB interface itself, past Android's audio. Its
 * device, buffer and output pair, how it runs, and the driver's counters under "Details".
 */
export function UsbPlaybackSettings({ settings, change, status }: Props) {
  const devices = usbAudioDevices();
  const running = !!status?.running;
  const pairs = Math.max(1, Math.floor((running ? status.outputChannels : 2) / 2));
  /** Effect names by kind, in the interface language. */
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    loadBuiltins()
      .then((found) => {
        if (!cancelled) setNames(Object.fromEntries(found.map((b) => [b.kind, nativeText(b.name)])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <label>
        {t('Device')}
        <span>
          {devices.length ? devices.map((d) => d.name).join(', ') : t('No USB audio interface is connected.')}
          {running && (
            <>
              {' · '}
              {(status.rate / 1000).toLocaleString()} kHz ·{' '}
              {t('{out} out / {in} in', { out: status.outputChannels, in: status.inputChannels })}
            </>
          )}
        </span>
      </label>
      <div className="audio-mode">
        {t('Buffer')}
        <span className="score-controls" role="radiogroup" aria-label={t('Buffer')}>
          {buffers.map((item) => (
            <button
              key={item.id}
              role="radio"
              aria-checked={settings.usbBuffer === item.id}
              className={settings.usbBuffer === item.id ? 'button light' : 'button subtle'}
              onClick={() => change({ usbBuffer: item.id })}
            >
              {item.label()}
            </button>
          ))}
        </span>
      </div>
      <label>
        {t('Output')}
        <select value={settings.output} onChange={(event) => change({ output: Number(event.target.value) })}>
          {Array.from({ length: pairs }, (_, pair) => (
            <option key={pair} value={pair * 2}>
              {t('Outputs {a}/{b}', { a: pair * 2 + 1, b: pair * 2 + 2 })}
            </option>
          ))}
        </select>
      </label>
      <MonoSwitch on={settings.mono} onChange={(mono) => change({ mono })} />
      <RealCabSwitch on={settings.realCab} onChange={(realCab) => change({ realCab })} />
      <p className={running ? 'usb-status usb-status-running' : 'usb-status'}>
        {running
          ? t('Running · latency ≈ {ms} ms · real time {realtime} · effects load {load} %', {
              ms: status.latencyMs.toFixed(1),
              realtime: status.realtime ? t('on') : t('off'),
              load: status.loadMean.toFixed(0),
            })
          : t('Starts when a song is opened.')}
      </p>
      <p>
        {t(
          'LoopStudio drives the interface itself, past Android’s audio. Song, stems and what you hear of yourself all go through it. Other apps cannot use the interface meanwhile.',
        )}
      </p>
      {running && (
        <details className="usb-details">
          <summary>{t('Details')}</summary>
          {!status.realtime && <p>{realtimeWhy(status)}</p>}
          <p>
            {status.highSpeed ? 'High Speed' : 'Full Speed'} ·{' '}
            {t('Out {channels} × {bits} bit', { channels: status.outputChannels, bits: status.outputBits })} ·{' '}
            {t('In {channels} × {bits} bit', { channels: status.inputChannels, bits: status.inputBits })}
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
          <AheadLoad />
          {status.links.length > 0 && (
            <ul>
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
        </details>
      )}
    </>
  );
}
