import { useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import qrcode from 'qrcode-generator';
import { t } from './i18n';

type WebDevice = {
  id: number;
  name: string;
  address: string;
  seenMsAgo: number | null;
  project: string | null;
};
export type WebAccessInfo = {
  running: boolean;
  port: number;
  addresses: string[];
  code: string;
  devices: WebDevice[];
};

const SETTING = 'loopstudio.webAccess.on';
/** A browser counts as connected while it reports in (every 30 s). */
const ACTIVE_MS = 75_000;

/** Whether web access is switched on in the settings (and so comes back after a restart). */
export function webAccessWanted(): boolean {
  try {
    return localStorage.getItem(SETTING) === '1';
  } catch {
    return false;
  }
}
function setWanted(on: boolean) {
  try {
    localStorage.setItem(SETTING, on ? '1' : '0');
  } catch {
    // Then web access has to be switched on again after a restart.
  }
}

/** Switches web access back on at start if it was on when the app closed. */
export function restoreWebAccess() {
  if (isTauri() && webAccessWanted()) void invoke('web_access_start').catch(() => {});
}

/** The browsers that reported in lately. */
export function activeBrowsers(info: WebAccessInfo | null): WebDevice[] {
  return (info?.devices ?? []).filter((d) => d.seenMsAgo !== null && d.seenMsAgo < ACTIVE_MS);
}

export function joinUrl(info: Pick<WebAccessInfo, 'port' | 'code'>, address: string) {
  return `http://${address}:${info.port}/?code=${encodeURIComponent(info.code)}`;
}

export function QrCode({ text }: { text: string }) {
  const cells = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    const dark: string[] = [];
    for (let row = 0; row < count; row++)
      for (let col = 0; col < count; col++) if (qr.isDark(row, col)) dark.push(`M${col} ${row}h1v1h-1z`);
    return { count, path: dark.join('') };
  }, [text]);
  return (
    <svg
      className="web-qr"
      viewBox={`-2 -2 ${cells.count + 4} ${cells.count + 4}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={t('QR code for {address}', { address: text })}
    >
      <rect x="-2" y="-2" width={cells.count + 4} height={cells.count + 4} fill="#fff" />
      <path d={cells.path} fill="#0d1015" />
    </svg>
  );
}

/** Master: lets other devices practise with this device's projects in a browser. */
export function WebAccessPanel() {
  const [info, setInfo] = useState<WebAccessInfo | null>(null);
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  const run = async (command: string, args?: Record<string, unknown>) => {
    try {
      setError('');
      const next = await invoke<WebAccessInfo | null>(command, args);
      setInfo(next ?? (await invoke<WebAccessInfo>('web_access_status')));
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    let alive = true;
    const poll = () =>
      void invoke<WebAccessInfo>('web_access_status')
        .then((next) => alive && setInfo(next))
        .catch(() => {});
    poll();
    const timer = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  if (!isTauri()) return null;
  const running = !!info?.running;
  const shownAddress = info?.addresses.includes(address) ? address : (info?.addresses[0] ?? '');
  const active = activeBrowsers(info);
  const known = (info?.devices ?? []).filter((d) => !active.includes(d));
  return (
    <section className="instrument-card web-access">
      <div className="instrument-toolbar">
        <h2>{t('Web access')}</h2>
        <label className="web-switch">
          <input
            type="checkbox"
            checked={running}
            onChange={(event) => {
              setWanted(event.target.checked);
              void run(event.target.checked ? 'web_access_start' : 'web_access_stop');
            }}
          />
          <span>{running ? t('Server on') : t('Off')}</span>
        </label>
      </div>
      <p>
        {t(
          'Other devices in this network practise with the projects of this device in a browser – phones, tablets and laptops, without installing anything. Projects stay here and are not changed; everyone’s practice settings stay in their own browser.',
        )}
      </p>
      {running && info && (
        <>
          {shownAddress ? (
            <div className="web-join-box">
              <QrCode text={joinUrl(info, shownAddress)} />
              <div>
                <p className="analysis-hint">{t('Scan to open LoopStudio in a browser')}</p>
                <strong className="web-address">
                  {shownAddress}:{info.port}
                </strong>
                {info.addresses.length > 1 && (
                  <select
                    aria-label={t('Network address')}
                    value={shownAddress}
                    onChange={(event) => setAddress(event.target.value)}
                  >
                    {info.addresses.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                )}
                <p className="web-code">
                  {t('Code')} <strong>{info.code}</strong>
                </p>
                <button className="button subtle" onClick={() => void run('web_access_new_code')}>
                  {t('New code')}
                </button>
              </div>
            </div>
          ) : (
            <p className="analysis-error">{t('This device is not connected to a network.')}</p>
          )}
          <h3>
            {t('Connected browsers')} · {active.length}
          </h3>
          {[...active, ...known].map((device) => (
            <div className={`web-device ${active.includes(device) ? 'active' : ''}`} key={device.id}>
              <span className="web-dot" aria-hidden="true" />
              <span>
                <strong>{device.name}</strong>
                <small>
                  {active.includes(device)
                    ? device.project
                      ? t('Practising “{name}”', { name: device.project })
                      : t('Choosing a song')
                    : t('Not connected')}
                </small>
              </span>
              <button
                className="button subtle"
                onClick={() => void run('web_access_remove', { id: device.id })}
              >
                {t('Remove')}
              </button>
            </div>
          ))}
          {!info.devices.length && <p className="analysis-hint">{t('No browser has joined yet.')}</p>}
          <p className="analysis-hint">
            {t(
              'In a browser there is no recording, no effects and no MIDI, and the app must stay open on this device.',
            )}
          </p>
        </>
      )}
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
