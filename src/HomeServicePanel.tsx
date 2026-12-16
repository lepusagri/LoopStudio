import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { locale, t } from './i18n';
import { iosApp, mobileApp } from './platform';
import { bandState, masterAddress, setMulticast, type FoundMaster } from './bandSession';
import { homeSyncSettings, setHomeSyncSettings, type HomeSyncSettings } from './homeSync';

type HomeDevice = {
  id: number;
  name: string;
  address: string;
  seenMsAgo: number | null;
  platform: string;
};
type HomeJob = {
  id: string;
  title: string;
  device: string;
  kind: 'separate' | 'detect';
  state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  percent: number;
  position: number | null;
  error: string | null;
};
type HomeServiceInfo = {
  running: boolean;
  port: number;
  addresses: string[];
  code: string;
  name: string;
  devices: HomeDevice[];
  acceptJobs: boolean;
  jobs: HomeJob[];
  allowSync: boolean;
  syncLog: SyncLogEntry[];
};
type SyncLogEntry = { at: number; device: string; name: string; what: 'created' | 'changed' | 'deleted' };
export type LinkInfo = { address: string; port: number; name: string };
type HomeHello = {
  state: 'ok' | 'unreachable' | 'unknown';
  name: string | null;
  version: string | null;
  analysisReady: boolean;
  syncs: boolean;
  message: string | null;
};

const SETTING = 'loopstudio.homeService.on';
/** A device counts as connected while it reported in lately. */
const ACTIVE_MS = 75_000;

function homeServiceWanted(): boolean {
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
    // Then the home service has to be switched on again after a restart.
  }
}

/** Switches the PC home service back on at start if it was on when the app closed. */
export function restoreHomeService() {
  if (isTauri() && !mobileApp && homeServiceWanted()) void invoke('home_service_start').catch(() => {});
}

/** The settings section: the home service on the PC, "Connect to PC" on tablets and phones. */
export function HomeServicePanel() {
  if (!isTauri()) return null;
  return mobileApp ? <HomeLinkCard /> : <HomeServiceCard />;
}

function platformLabel(platform: string): string {
  return platform === 'ios' ? 'iOS' : platform === 'android' ? 'Android' : t('Device');
}

/** PC: lets the user's own tablets and phones pair with this PC. */
function HomeServiceCard() {
  const [info, setInfo] = useState<HomeServiceInfo | null>(null);
  const [error, setError] = useState('');
  const run = async (command: string, args?: Record<string, unknown>) => {
    try {
      setError('');
      const next = await invoke<HomeServiceInfo | null>(command, args);
      setInfo(next ?? (await invoke<HomeServiceInfo>('home_service_status')));
    } catch (e) {
      setError(String(e));
    }
  };
  useEffect(() => {
    let alive = true;
    const poll = () =>
      void invoke<HomeServiceInfo>('home_service_status')
        .then((next) => alive && setInfo(next))
        .catch(() => {});
    poll();
    const timer = setInterval(poll, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const running = !!info?.running;
  return (
    <section className="instrument-card web-access home-service">
      <div className="instrument-toolbar">
        <h2>{t('PC home service')}</h2>
        <label className="web-switch">
          <input
            type="checkbox"
            checked={running}
            onChange={(event) => {
              setWanted(event.target.checked);
              void run(event.target.checked ? 'home_service_start' : 'home_service_stop');
            }}
          />
          <span>{running ? t('On') : t('Off')}</span>
        </label>
      </div>
      <p>
        {t(
          'Your own tablets and phones connect to this PC, have tracks separated and notes detected here and keep their projects in sync with it.',
        )}
      </p>
      {running && info && (
        <>
          <div className="home-code">
            <span>
              <small>{t('Device code')}</small>
              <strong>{info.code}</strong>
            </span>
            <button className="button subtle" onClick={() => void run('home_service_new_code')}>
              {t('New code')}
            </button>
          </div>
          <p className="analysis-hint">
            {t('Enter this code only on your own devices. It is not the code for web access.')}
          </p>
          <h3>
            {t('Paired devices')} · {info.devices.length}
          </h3>
          {info.devices.map((device) => {
            const active = device.seenMsAgo !== null && device.seenMsAgo < ACTIVE_MS;
            return (
              <div className={`web-device ${active ? 'active' : ''}`} key={device.id}>
                <span className="web-dot" aria-hidden="true" />
                <span>
                  <strong>{device.name}</strong>
                  <small>
                    {platformLabel(device.platform)} · {active ? t('Connected') : t('Not connected')}
                  </small>
                </span>
                <button
                  className="button subtle"
                  onClick={() => void run('home_service_remove', { id: device.id })}
                >
                  {t('Remove')}
                </button>
              </div>
            );
          })}
          {!info.devices.length && <p className="analysis-hint">{t('No device has paired yet.')}</p>}
          <div className="instrument-toolbar home-jobs-head">
            <h3>{t('Jobs')}</h3>
            <label className="web-switch">
              <input
                type="checkbox"
                checked={info.acceptJobs}
                onChange={(event) => void run('home_service_accept_jobs', { accept: event.target.checked })}
              />
              <span>{t('Accept jobs from devices')}</span>
            </label>
          </div>
          {info.jobs.map((job) => (
            <div className={`web-device home-job ${job.state}`} key={job.id}>
              <span>
                <strong>
                  {job.title || t('Recording')} ·{' '}
                  {job.kind === 'separate' ? t('Separate tracks') : t('Tracks and notes')}
                </strong>
                <small>
                  {job.device} · {jobState(job)}
                </small>
              </span>
              {(job.state === 'queued' || job.state === 'running') && (
                <button
                  className="button subtle"
                  onClick={() => void run('home_service_cancel_job', { id: job.id })}
                >
                  {t('Cancel')}
                </button>
              )}
            </div>
          ))}
          {!info.jobs.length && <p className="analysis-hint">{t('No jobs yet.')}</p>}
          <p className="analysis-hint">
            {t(
              'While this PC runs an analysis of its own, jobs from devices wait until it has finished. Results wait a week to be fetched.',
            )}
          </p>
          <div className="instrument-toolbar home-jobs-head">
            <h3>{t('Project sync')}</h3>
            <label className="web-switch">
              <input
                type="checkbox"
                checked={info.allowSync}
                onChange={(event) => void run('home_service_allow_sync', { allow: event.target.checked })}
              />
              <span>{t('Devices may sync projects')}</span>
            </label>
          </div>
          <p className="analysis-hint">
            {t(
              'This PC keeps the projects of your devices. What a device deletes goes to the recycle bin here.',
            )}
          </p>
          {info.syncLog.map((entry, index) => (
            <div className="web-device home-sync-log" key={`${entry.at}-${index}`}>
              <span>
                <strong>{entry.name}</strong>
                <small>
                  {entry.device} ·{' '}
                  {entry.what === 'created'
                    ? t('new from the device')
                    : entry.what === 'changed'
                      ? t('changed on the device')
                      : t('deleted on the device, in the recycle bin')}{' '}
                  ·{' '}
                  {new Date(entry.at * 1000).toLocaleTimeString(locale(), {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </small>
              </span>
            </div>
          ))}
          <p className="analysis-hint">
            {info.addresses.length
              ? t('Found in the network as “{name}” · {address}:{port}', {
                  name: info.name,
                  address: info.addresses[0],
                  port: info.port,
                })
              : t('This device is not connected to a network.')}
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

function jobState(job: HomeJob): string {
  switch (job.state) {
    case 'queued':
      return job.position && job.position > 1 ? t('waiting (place {n})', { n: job.position }) : t('waiting');
    case 'running':
      return t('running · {percent} %', { percent: Math.round(job.percent) });
    case 'done':
      return t('done');
    case 'cancelled':
      return t('cancelled');
    default:
      return job.error ? t('failed: {reason}', { reason: job.error }) : t('failed');
  }
}

/** The name this device pairs under; the PC shows it in its list. */
function deviceName(): string {
  if (!iosApp) return t('Android device');
  return /\biPad\b/.test(navigator.userAgent) ||
    (navigator.maxTouchPoints > 1 && !/\biPhone\b/.test(navigator.userAgent))
    ? 'iPad'
    : 'iPhone';
}

/** Tablet or phone: finds LoopStudio on the user's PC and pairs with it by its device code. */
export function HomePairForm({ onPaired }: { onPaired: (link: LinkInfo) => void }) {
  const [found, setFound] = useState<FoundMaster[]>([]);
  const [searching, setSearching] = useState(false);
  const [chosen, setChosen] = useState('');
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function search() {
    setSearching(true);
    setMulticast(true);
    try {
      const list = await invoke<FoundMaster[]>('home_discover', { waitMs: 2000 });
      setFound(list);
      setChosen((old) => old || (list[0] ? masterAddress(list[0]) : ''));
    } catch {
      // Pairing by address still works when the network blocks the search.
    } finally {
      if (bandState().role === 'off') setMulticast(false);
      setSearching(false);
    }
  }
  useEffect(() => {
    const timer = setTimeout(() => void search());
    return () => clearTimeout(timer);
  }, []);

  async function pair() {
    const target = manual ? address : chosen;
    if (!target.trim()) {
      setError(t('Choose a PC or enter its address.'));
      return;
    }
    if (!code.trim()) {
      setError(t('Enter the device code shown on the PC.'));
      return;
    }
    const port = manual ? undefined : found.find((pc) => masterAddress(pc) === chosen)?.port;
    setBusy(true);
    setError('');
    try {
      const next = await invoke<LinkInfo>('home_link_pair', {
        address: target,
        port,
        code,
        name: deviceName(),
        platform: iosApp ? 'ios' : 'android',
      });
      setCode('');
      onPaired(next);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p>
        {t(
          'Switch on the PC home service in LoopStudio on your PC (Global settings) and enter the device code shown there.',
        )}
      </p>
      {!manual &&
        found.map((pc) => {
          const value = masterAddress(pc);
          return (
            <label className={`web-device ${chosen === value ? 'active' : ''}`} key={`${pc.name}-${value}`}>
              <input
                type="radio"
                name="home-pc"
                checked={chosen === value}
                onChange={() => setChosen(value)}
              />
              <span>
                <strong>{pc.name}</strong>
                <small>{value}</small>
              </span>
            </label>
          );
        })}
      {!manual && !found.length && (
        <p className="analysis-hint">{searching ? t('Searching …') : t('No PC found in this network.')}</p>
      )}
      {manual && (
        <input
          className="home-input"
          type="text"
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          aria-label={t('Address of the PC')}
          placeholder="192.168.1.20"
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            setError('');
          }}
        />
      )}
      <div className="home-actions">
        <input
          className="home-input"
          type="text"
          autoCapitalize="characters"
          autoCorrect="off"
          aria-label={t('Device code')}
          placeholder="OWL-6342"
          value={code}
          onChange={(event) => {
            setCode(event.target.value);
            setError('');
          }}
          onKeyDown={(event) => event.key === 'Enter' && void pair()}
        />
        <button className="button" disabled={busy} onClick={() => void pair()}>
          {busy ? t('Connecting …') : t('Connect')}
        </button>
      </div>
      <div className="home-actions">
        <button className="link-button" onClick={() => setManual(!manual)}>
          {manual ? t('Choose a found PC') : t('PC not in the list? Enter its address')}
        </button>
        {!manual && (
          <button className="link-button" disabled={searching} onClick={() => void search()}>
            {searching ? t('Searching …') : t('Search again')}
          </button>
        )}
      </div>
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Tablet or phone: pairs with LoopStudio on the user's PC. */
function HomeLinkCard() {
  const [link, setLink] = useState<LinkInfo | null | undefined>(undefined);
  const [hello, setHello] = useState<HomeHello | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function check() {
    setChecking(true);
    try {
      setHello(await invoke<HomeHello>('home_link_check'));
    } catch (e) {
      setHello({
        state: 'unreachable',
        name: null,
        version: null,
        analysisReady: false,
        syncs: false,
        message: String(e),
      });
    } finally {
      setChecking(false);
    }
  }
  useEffect(() => {
    void invoke<LinkInfo | null>('home_link_status').then((value) => {
      setLink(value);
      if (value) void check();
    });
  }, []);

  async function unpair() {
    setBusy(true);
    try {
      await invoke('home_link_unpair');
      setLink(null);
      setHello(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (link === undefined) return null;
  if (link) {
    const state = checking ? 'checking' : (hello?.state ?? 'checking');
    const label =
      state === 'ok'
        ? t('Reachable')
        : state === 'unreachable'
          ? t('Not reachable')
          : state === 'unknown'
            ? t('Pair again')
            : t('Checking …');
    return (
      <section className="instrument-card web-access home-service">
        <div className="instrument-toolbar">
          <h2>{t('Connect to PC')}</h2>
          <span className={`home-state ${state}`}>{label}</span>
        </div>
        <div className="web-device active">
          <span className="web-dot" aria-hidden="true" />
          <span>
            <strong>{hello?.name ?? link.name}</strong>
            <small>
              {hello?.state === 'ok'
                ? `LoopStudio ${hello.version ?? ''} · ${
                    hello.analysisReady ? t('Analysis ready') : t('Analysis not set up on the PC')
                  }`
                : `${link.address}:${link.port}`}
            </small>
          </span>
        </div>
        {hello?.message && hello.state !== 'ok' && <p className="analysis-hint">{hello.message}</p>}
        <SyncSettings off={hello?.state === 'ok' && !hello.syncs} />
        <div className="home-actions">
          <button className="button subtle" disabled={checking} onClick={() => void check()}>
            {t('Check connection')}
          </button>
          <button className="button subtle" disabled={busy} onClick={() => void unpair()}>
            {t('Disconnect')}
          </button>
        </div>
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
      </section>
    );
  }
  return (
    <section className="instrument-card web-access home-service">
      <div className="instrument-toolbar">
        <h2>{t('Connect to PC')}</h2>
      </div>
      <HomePairForm
        onPaired={(next) => {
          setLink(next);
          void check();
        }}
      />
    </section>
  );
}

/** Tablet or phone: how projects are synced with the PC. */
function SyncSettings({ off }: { off: boolean }) {
  const [settings, setSettings] = useState<HomeSyncSettings>(homeSyncSettings);
  const change = (key: keyof HomeSyncSettings, value: boolean) => {
    const next = { ...settings, [key]: value };
    setSettings(next);
    setHomeSyncSettings(next);
  };
  const option = (key: keyof HomeSyncSettings, label: string) => (
    <label className="web-switch">
      <input
        type="checkbox"
        checked={settings[key]}
        onChange={(event) => change(key, event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
  return (
    <div className="home-sync-settings">
      <h3>{t('Sync projects')}</h3>
      <p className="analysis-hint">
        {t(
          'The PC keeps all projects. Changes on both sides are merged; where both changed the same thing, the PC’s version wins and this device keeps its own as a copy.',
        )}
      </p>
      {off && <p className="analysis-hint">{t('Syncing projects is switched off on the PC.')}</p>}
      {option('auto', t('Sync automatically (at start and in the project list)'))}
      {option('keepAll', t('Keep all projects of the PC on this device'))}
      {option('takes', t('Sync recorded takes too'))}
      {option('wifiOnly', t('Sync automatically only in Wi-Fi'))}
    </div>
  );
}
