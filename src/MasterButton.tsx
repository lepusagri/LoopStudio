import { useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { RadioTower, X } from 'lucide-react';
import { bandDeviceName, bandState, startMaster, stopMaster, useBandSession } from './bandSession';
import { activeBrowsers, joinUrl, QrCode, webAccessWanted, type WebAccessInfo } from './WebAccessPanel';
import { webClient } from './platform';
import { t } from './i18n';

/**
 * The master of a band session: starts the band hub and web access for browsers together, and
 * keeps the join details (code, QR, addresses) up to date while it runs.
 */
export function useMaster(onError: (message: string) => void) {
  const band = useBandSession();
  const [web, setWeb] = useState<WebAccessInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const master = band.role === 'master';
  const previous = useRef(band.role);

  // Web access follows the master, unless it is switched on in the settings anyway. This also
  // covers a master stopped elsewhere.
  useEffect(() => {
    if (previous.current === 'master' && band.role !== 'master' && !webAccessWanted())
      void invoke('web_access_stop').catch(() => {});
    previous.current = band.role;
  }, [band.role]);

  useEffect(() => {
    if (!master) return;
    let alive = true;
    const poll = () =>
      void invoke<WebAccessInfo>('web_access_status')
        .then((next) => alive && setWeb(next))
        .catch(() => {});
    poll();
    const timer = setInterval(poll, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [master]);

  async function start() {
    setBusy(true);
    try {
      await startMaster(bandDeviceName() || 'LoopStudio');
      const now = bandState();
      if (now.role !== 'master') {
        if (now.error) onError(now.error);
        return;
      }
      try {
        setWeb(await invoke<WebAccessInfo>('web_access_start'));
      } catch (e) {
        onError(t('Web access could not be started: {reason}', { reason: String(e) }));
      }
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    setBusy(true);
    await stopMaster();
    setBusy(false);
  }
  const devices = band.host?.peers.filter((p) => p.address !== '127.0.0.1').length ?? 0;
  const browsers = activeBrowsers(web).length;
  return { band, master, web, busy, start, stop, devices, browsers };
}
export type MasterState = ReturnType<typeof useMaster>;

/** While this device is the master: who follows, the QR code and code to join, and "Stop master". */
export function MasterJoin({ state, onStop }: { state: MasterState; onStop?: () => void }) {
  const [address, setAddress] = useState('');
  const { web, devices, browsers, busy } = state;
  const shownAddress = web?.addresses.includes(address) ? address : (web?.addresses[0] ?? '');
  return (
    <div className="master-join">
      <p>
        {t('Tablets with LoopStudio: {count}', { count: devices })} ·{' '}
        {t('Browsers: {count}', { count: browsers })}
      </p>
      {web?.running && shownAddress ? (
        <div className="web-join-box">
          <QrCode text={joinUrl(web, shownAddress)} />
          <div>
            <p className="analysis-hint">{t('Scan to open LoopStudio in a browser')}</p>
            <strong className="web-address">
              {shownAddress}:{web.port}
            </strong>
            {web.addresses.length > 1 && (
              <select
                aria-label={t('Network address')}
                value={shownAddress}
                onChange={(event) => setAddress(event.target.value)}
              >
                {web.addresses.map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            )}
            <p className="web-code">
              {t('Code')} <strong>{web.code}</strong>
            </p>
          </div>
        </div>
      ) : (
        <p className="analysis-hint">{t('Web access is not running.')}</p>
      )}
      <p className="analysis-hint">
        {t('Tablets with LoopStudio join under Connect → Band session or find the master by themselves.')}
      </p>
      <button
        className="button subtle"
        disabled={busy}
        onClick={() => {
          onStop?.();
          void state.stop();
        }}
      >
        {t('Stop master')}
      </button>
    </div>
  );
}

/**
 * Makes this device the master in one tap: starts the band session hub and web access for
 * browsers. While it runs, the button shows how many devices follow and opens a window with the
 * join code and "Stop master".
 */
export function MasterButton({ onError }: { onError: (message: string) => void }) {
  const state = useMaster(onError);
  const [open, setOpen] = useState(false);
  const { band, master, busy, devices, browsers } = state;
  if (webClient || !isTauri() || band.role === 'slave') return null;
  return (
    <>
      <button
        className={`button focus-keep master-toggle ${master ? 'on' : 'subtle'}`}
        disabled={busy}
        aria-pressed={master}
        title={
          master
            ? t('This device is the master. Show the join code or stop the master.')
            : t('Make this device the master: tablets and browsers in the WLAN can follow it.')
        }
        aria-label={master ? t('Master · {count} devices', { count: devices + browsers }) : t('Master')}
        onClick={() => (master ? setOpen(true) : void state.start())}
      >
        <RadioTower size={16} />{' '}
        <span className="master-label">
          {master ? t('Master · {count} devices', { count: devices + browsers }) : t('Master')}
        </span>
      </button>
      {open && master && (
        <div className="modal-backdrop" onClick={() => setOpen(false)}>
          <div
            className="help-modal master-modal"
            role="dialog"
            aria-label={t('Master')}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              autoFocus
              className="close-modal icon-button"
              title={t('Close')}
              onClick={() => setOpen(false)}
            >
              <X size={18} />
            </button>
            <h2>{t('This device is the master')}</h2>
            <MasterJoin state={state} onStop={() => setOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}
