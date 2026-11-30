import { useEffect, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import {
  bufferSizes,
  listAudioDevices,
  type AudioHost,
  type AudioMode,
  type AudioSettings,
} from './nativeAudio';
import { t } from './i18n';

type Props = {
  settings: AudioSettings;
  onChange: (settings: AudioSettings) => void;
};

/**
 * Where the sound goes: the browser engine, the system's audio API or ASIO, and the device's
 * settings. Kept per device, not in the project.
 */
export function AudioSettingsPanel({ settings, onChange }: Props) {
  const [hosts, setHosts] = useState<AudioHost[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    listAudioDevices()
      .then((found) => {
        if (!cancelled) setHosts(found);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const modes: { mode: AudioMode; label: string }[] = [
    { mode: 'browser', label: t('Browser') },
    { mode: 'native', label: t('Native') },
    ...(hosts?.some((host) => host.mode === 'asio') ? [{ mode: 'asio' as const, label: 'ASIO' }] : []),
  ];
  const host = hosts?.find((item) => item.mode === settings.mode);
  const device =
    host?.devices.find((item) => item.id === settings.device) ?? host?.devices.find((item) => item.isDefault);
  const change = (patch: Partial<AudioSettings>) => onChange({ ...settings, ...patch });
  const pairs = Math.max(1, Math.floor((device?.outputChannels ?? 2) / 2));

  return (
    <section className="instrument-card audio-settings">
      <div className="instrument-toolbar">
        <strong>{t('Audio')}</strong>
        {isTauri() && (
          <button className="button subtle" onClick={() => setReload((value) => value + 1)}>
            {t('Search devices again')}
          </button>
        )}
      </div>
      <div className="settings-fields">
        <div className="audio-mode">
          {t('Playback through')}
          <span className="score-controls" role="radiogroup" aria-label={t('Playback through')}>
            {modes.map((item) => (
              <button
                key={item.mode}
                role="radio"
                aria-checked={settings.mode === item.mode}
                className={settings.mode === item.mode ? 'button light' : 'button subtle'}
                disabled={!isTauri() && item.mode !== 'browser'}
                onClick={() => change({ mode: item.mode, device: null, sampleRate: null, bufferSize: null })}
              >
                {item.label}
              </button>
            ))}
          </span>
        </div>
        {settings.mode === 'browser' ? (
          <p>
            {t(
              'The sound runs through the browser part of the app, as before; the audio engine (beta) in the practice settings decides about gapless loops and pitch.',
            )}
          </p>
        ) : (
          <>
            {host?.error && (
              <p className="analysis-error" role="alert">
                {host.error}
              </p>
            )}
            <label>
              {settings.mode === 'asio' ? t('Driver') : t('Device')}
              <select
                value={device?.id ?? ''}
                onChange={(event) =>
                  change({ device: event.target.value || null, sampleRate: null, bufferSize: null })
                }
              >
                {!host?.devices.length && (
                  <option value="">{hosts ? t('No device found') : t('Searching …')}</option>
                )}
                {host?.devices.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.isDefault ? ` (${t('default')})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Sample rate')}
              <select
                value={settings.sampleRate ?? ''}
                onChange={(event) => change({ sampleRate: Number(event.target.value) || null })}
              >
                <option value="">
                  {t('Device default')}
                  {device?.defaultRate ? ` (${(device.defaultRate / 1000).toLocaleString()} kHz)` : ''}
                </option>
                {device?.sampleRates.map((rate) => (
                  <option key={rate} value={rate}>
                    {(rate / 1000).toLocaleString()} kHz
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Buffer')}
              <select
                value={settings.bufferSize ?? ''}
                onChange={(event) => change({ bufferSize: Number(event.target.value) || null })}
              >
                <option value="">{t('Driver default')}</option>
                {bufferSizes(device).map((size) => (
                  <option key={size} value={size}>
                    {t('{frames} samples', { frames: size })}
                    {` (${((size / (settings.sampleRate ?? device?.defaultRate ?? 48000)) * 1000).toFixed(1)} ms)`}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Output')}
              <select
                value={settings.output}
                onChange={(event) => change({ output: Number(event.target.value) })}
              >
                {Array.from({ length: pairs }, (_, pair) => (
                  <option key={pair} value={pair * 2}>
                    {t('Outputs {a}/{b}', { a: pair * 2 + 1, b: pair * 2 + 2 })}
                  </option>
                ))}
              </select>
            </label>
            <p>
              {settings.mode === 'asio'
                ? t(
                    'With ASIO the driver often sets the buffer itself (in its own control panel). If the device is lost, playback goes back to the player and says so.',
                  )
                : t('If the device is lost, playback goes back to the player and says so.')}
            </p>
          </>
        )}
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
