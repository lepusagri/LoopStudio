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
import { UsbPlaybackSettings, useUsbStatus } from './UsbSettings';
import { EngineStatus } from './EngineStatus';
import { MonoSwitch, RealCabSwitch } from './MonoSwitch';
import { detachUsbAudio, usbAudioAvailable, usbAudioDevices } from './usbAudio';

type Props = {
  /** Which half to show: where the sound goes, or the inputs for takes. */
  part: 'playback' | 'recording';
  /** The audio engine (beta) for browser playback: gapless loops and adjustable pitch. */
  engineEnabled: boolean;
  onEngineEnabled: (enabled: boolean) => void;
  settings: AudioSettings;
  onChange: (settings: AudioSettings) => void;
};

/**
 * Where the sound goes: the browser engine, the system's audio API or ASIO, and the device's
 * settings. Kept per device, not in the project.
 */
export function AudioSettingsPanel({ part, engineEnabled, onEngineEnabled, settings, onChange }: Props) {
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

  const usb = settings.mode === 'usb';
  const usbStatus = useUsbStatus(usb);
  const modes: { mode: AudioMode; label: string }[] = [
    { mode: 'browser', label: t('Browser') },
    { mode: 'native', label: t('Native') },
    ...(hosts?.some((host) => host.mode === 'asio') ? [{ mode: 'asio' as const, label: 'ASIO' }] : []),
    // Android with an interface attached (or already chosen): the app's own USB driver.
    ...(usbAudioAvailable() && (usb || usbAudioDevices().length > 0)
      ? [{ mode: 'usb' as const, label: t('USB direct') }]
      : []),
  ];
  const host = hosts?.find((item) => item.mode === settings.mode);
  const device =
    host?.devices.find((item) => item.id === settings.device) ?? host?.devices.find((item) => item.isDefault);
  const change = (patch: Partial<AudioSettings>) => onChange({ ...settings, ...patch });
  const pairs = Math.max(1, Math.floor((device?.outputChannels ?? 2) / 2));
  const input =
    host?.inputs?.find((item) => item.id === settings.inputDevice) ??
    host?.inputs?.find((item) => item.isDefault);
  const inputChannels = Math.min(
    8,
    usb
      ? usbStatus?.running
        ? usbStatus.inputChannels
        : 2
      : settings.mode === 'asio'
        ? (device?.inputChannels ?? 0)
        : (input?.channels ?? 0),
  );
  const toggleInput = (channel: number, on: boolean) =>
    change({
      inputs: on
        ? [...settings.inputs.filter((c) => c !== channel), channel].sort((x, y) => x - y)
        : settings.inputs.filter((c) => c !== channel),
    });
  const nameInput = (channel: number, name: string) => {
    const names = [...settings.inputNames];
    while (names.length <= channel) names.push('');
    names[channel] = name;
    change({ inputNames: names });
  };

  return (
    <section className="instrument-card audio-settings">
      <div className="instrument-toolbar">
        <strong>{part === 'playback' ? t('Playback through') : t('Recording takes')}</strong>
        {isTauri() && (
          <button className="button subtle" onClick={() => setReload((value) => value + 1)}>
            {t('Search devices again')}
          </button>
        )}
      </div>
      <div className="settings-fields">
        {part === 'playback' && (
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
                  onClick={() => {
                    if (usb && item.mode !== 'usb') void detachUsbAudio().catch(() => undefined);
                    change({ mode: item.mode, device: null, sampleRate: null, bufferSize: null });
                  }}
                >
                  {item.label}
                </button>
              ))}
            </span>
          </div>
        )}
        {settings.mode === 'browser' ? (
          part === 'recording' ? (
            <p>{t('Takes are recorded with the native or ASIO playback. Choose it under Playback.')}</p>
          ) : (
            <>
              <label className="check">
                <input
                  type="checkbox"
                  checked={engineEnabled}
                  onChange={(event) => onEngineEnabled(event.target.checked)}
                />
                {t('Audio engine (beta)')}
              </label>
              <p>
                {t(
                  'The sound runs through the browser part of the app. With the audio engine, loops play without a gap and the pitch can be changed; without it the player plays and the pitch stays fixed.',
                )}
              </p>
            </>
          )
        ) : usb && part === 'playback' ? (
          <UsbPlaybackSettings settings={settings} change={change} status={usbStatus} />
        ) : usb ? (
          <div className="audio-recording">
            {Array.from({ length: inputChannels }, (_, channel) => (
              <div key={channel} className="audio-input-row">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.inputs.includes(channel)}
                    onChange={(event) => toggleInput(channel, event.target.checked)}
                  />
                  {t('Input {n}', { n: channel + 1 })}
                </label>
                <input
                  type="text"
                  aria-label={t('Name of input {n}', { n: channel + 1 })}
                  placeholder={t('Guitar, vocals …')}
                  value={settings.inputNames[channel] ?? ''}
                  onChange={(event) => nameInput(channel, event.target.value)}
                />
              </div>
            ))}
            <p>
              {t(
                'With USB direct you hear these inputs live through their sound; takes cannot be recorded with it yet.',
              )}
            </p>
          </div>
        ) : (
          <>
            {host?.error && (
              <p className="analysis-error" role="alert">
                {host.error}
              </p>
            )}
            {part === 'playback' && (
              <>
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
                <MonoSwitch on={settings.mono} onChange={(mono) => change({ mono })} />
                <RealCabSwitch on={settings.realCab} onChange={(realCab) => change({ realCab })} />
                <EngineStatus />
              </>
            )}
            {part === 'recording' && (
              <div className="audio-recording">
                {settings.mode === 'native' && (
                  <label>
                    {t('Input device')}
                    <select
                      value={input?.id ?? ''}
                      onChange={(event) => change({ inputDevice: event.target.value || null })}
                    >
                      {!host?.inputs?.length && <option value="">{t('No device found')}</option>}
                      {host?.inputs?.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                          {item.isDefault ? ` (${t('default')})` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {Array.from({ length: inputChannels }, (_, channel) => (
                  <div key={channel} className="audio-input-row">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={settings.inputs.includes(channel)}
                        onChange={(event) => toggleInput(channel, event.target.checked)}
                      />
                      {t('Input {n}', { n: channel + 1 })}
                    </label>
                    <input
                      type="text"
                      aria-label={t('Name of input {n}', { n: channel + 1 })}
                      placeholder={t('Guitar, vocals …')}
                      value={settings.inputNames[channel] ?? ''}
                      onChange={(event) => nameInput(channel, event.target.value)}
                    />
                  </div>
                ))}
                {inputChannels === 0 && <p>{t('This device has no inputs.')}</p>}
                <label>
                  {t('Take offset (ms)')}
                  <input
                    type="number"
                    step="1"
                    min="-500"
                    max="500"
                    value={settings.recordOffsetMs}
                    onChange={(event) =>
                      change({
                        recordOffsetMs: Math.max(-500, Math.min(500, Number(event.target.value) || 0)),
                      })
                    }
                  />
                </label>
                <p>
                  {t(
                    'The device reports its delays, and takes are laid accordingly. If a take still sounds late against the song, enter how many milliseconds it should move earlier.',
                  )}
                </p>
              </div>
            )}
            {part === 'playback' && (
              <p>
                {settings.mode === 'asio'
                  ? t(
                      'With ASIO the driver often sets the buffer itself (in its own control panel). If the device is lost, playback goes back to the player and says so.',
                    )
                  : t('If the device is lost, playback goes back to the player and says so.')}
              </p>
            )}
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
