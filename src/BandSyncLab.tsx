import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import {
  bandClock,
  bandState,
  commandPeer,
  findMasters,
  joinMaster,
  masterAddress,
  setMulticast,
  type FoundMaster,
  leaveSession,
  resumeMaster,
  setLocalAudio,
  startMaster,
  stopMaster,
  useBandSession,
  type BandPeer,
} from './bandSession';
import { t } from './i18n';
import { loadMyTrack, saveMyTrack, type MyTrack } from './myTrack';
import type { StemKind } from './analysisTrack';

const NAME_KEY = 'loopstudio.band.deviceName';

function storedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function ms(value: number | null | undefined): string {
  return value == null ? '–' : `${value.toFixed(1)} ms`;
}

function percent(done: number, total: number): string {
  return total ? `${Math.floor((done / total) * 100)} %` : '';
}

function peerSong(peer: BandPeer, projectKey: string | null): string {
  if (peer.address === '127.0.0.1') return '';
  if (!projectKey) return '–';
  if (peer.projectKey !== projectKey || !peer.follow) return t('waiting');
  if (peer.follow === 'ready') return t('ready');
  if (peer.follow === 'error') return t('error');
  return `${t('loading')} ${peer.progress == null ? '' : `${Math.floor(peer.progress * 100)} %`}`.trim();
}

/**
 * Band session settings: start this device as master or join one, see who is connected and how
 * far each device is with the shared song, and check the shared clock with flashes or clicks.
 */
export function BandSyncLab() {
  const band = useBandSession();
  const [name, setName] = useState(storedName);
  const [address, setAddress] = useState('');
  const [found, setFound] = useState<FoundMaster[] | null>(null);
  const [flash, setFlash] = useState(false);
  const [click, setClick] = useState(false);
  const [outputLatency, setOutputLatency] = useState<number | null>(null);
  const [myTrack, setMyTrack] = useState<MyTrack>(loadMyTrack);
  function changeMyTrack(patch: Partial<MyTrack>) {
    const next = { ...myTrack, ...patch };
    setMyTrack(next);
    saveMyTrack(next);
  }
  const kinds: [StemKind | '', string][] = [
    ['', t('as the master saved it')],
    ['guitar', t('Guitar')],
    ['bass', t('Bass')],
    ['vocals', t('Vocals')],
    ['drums', t('Drums')],
    ['piano', t('Piano')],
    ['other', t('Other instruments')],
  ];
  const { role, host, stats, follow, localAudio, stemsLoading, error } = band;

  useEffect(() => {
    void resumeMaster(storedName());
  }, []);
  // Before joining: look for masters in the local network every few seconds.
  const searching = role === 'off' && isTauri();
  useEffect(() => {
    if (!searching) return;
    let active = true,
      timer: ReturnType<typeof setTimeout> | null = null;
    const look = async () => {
      try {
        const masters = await findMasters();
        if (active) setFound(masters);
      } catch {
        if (active) setFound([]);
      }
      if (active) timer = setTimeout(() => void look(), 3000);
    };
    void look();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (bandState().role === 'off') setMulticast(false);
    };
  }, [searching]);
  useEffect(() => {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      // Storage may be unavailable; the name is only a convenience.
    }
  }, [name]);

  const states = { connecting: t('connecting'), connected: t('connected'), closed: t('disconnected') };
  const followText = follow
    ? follow.state === 'loading'
      ? `${t('loading')} ${percent(follow.done, follow.total)}`.trim()
      : follow.state === 'opening'
        ? t('opening')
        : follow.state === 'ready'
          ? t('ready')
          : `${t('error')}: ${follow.error}`
    : t('waiting for the master to open a song');

  return (
    <section className="instrument-card band-lab">
      <div className="instrument-toolbar">
        <strong>{t('Band session')}</strong>
      </div>
      <div className="settings-fields">
        <p>
          {t(
            'Connects the devices of a band in the same WLAN. The master chooses the song; every other device fetches it and opens it, too. Start one device as master and join from the others with the address it shows.',
          )}
        </p>
        <label>
          {t('Device name')}
          <input
            value={name}
            maxLength={60}
            placeholder={t('e.g. Guitar tablet')}
            disabled={role !== 'off'}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {searching && (
          <div className="band-found">
            <strong>{t('Masters in the WLAN')}</strong>
            {found?.map((master) => (
              <div key={`${master.name}:${masterAddress(master)}`} className="band-found-row">
                <span>
                  {master.name}
                  <small>{masterAddress(master)}</small>
                </span>
                <button
                  className="button light small"
                  onClick={() => void joinMaster(masterAddress(master), name)}
                >
                  {t('Join')}
                </button>
              </div>
            ))}
            <small className="band-found-hint">
              {found === null || !found.length ? `${t('Searching …')} ` : ''}
              {t('Not listed? Enter the address by hand.')}
            </small>
          </div>
        )}
        {role === 'off' && (
          <label>
            {t('Address of the master')}
            <input
              value={address}
              inputMode="decimal"
              placeholder="192.168.1.20"
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void joinMaster(address, name)}
            />
          </label>
        )}
        <div className="score-controls">
          {role === 'off' && (
            <>
              <button className="button light" disabled={!isTauri()} onClick={() => void startMaster(name)}>
                {t('Start as master')}
              </button>
              <button className="button subtle" onClick={() => void joinMaster(address, name)}>
                {t('Join')}
              </button>
            </>
          )}
          {role === 'master' && (
            <button className="button subtle" onClick={() => void stopMaster()}>
              {t('Stop master')}
            </button>
          )}
          {role === 'slave' && (
            <button className="button subtle" onClick={leaveSession}>
              {t('Leave')}
            </button>
          )}
        </div>
        {role === 'master' && host && (
          <div className="band-host">
            <strong>
              {host.addresses.length
                ? t('Master address: {address}', {
                    address: host.addresses.map((a) => `${a}:${host.port}`).join(', '),
                  })
                : t('No network address found. Is the device in a WLAN?')}
            </strong>
            {!host.projectKey && <p>{t('Open a project: every connected device follows.')}</p>}
            <table className="band-peers">
              <thead>
                <tr>
                  <th>{t('Device name')}</th>
                  <th>{t('IP address')}</th>
                  <th>{t('Song')}</th>
                  <th>{t('Shortest round trip')}</th>
                  <th>{t('Uncertainty')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {host.peers.map((peer) => (
                  <tr key={peer.id} className={peer.seenMsAgo > 3000 ? 'stale' : undefined}>
                    <td>
                      {peer.name || t('unnamed')}
                      {peer.address === '127.0.0.1' ? ` (${t('this device')})` : ''}
                    </td>
                    <td>{peer.address}</td>
                    <td className={peer.follow === 'error' ? 'band-error' : undefined}>
                      {peerSong(peer, host.projectKey)}
                    </td>
                    <td>{ms(peer.rtt)}</td>
                    <td>{ms(peer.spread)}</td>
                    <td className="band-peer-actions">
                      {peer.address !== '127.0.0.1' && (
                        <>
                          <button
                            className="button subtle small"
                            title={t('Check the song on this device and open it again')}
                            onClick={() => void commandPeer(peer.id, 'reload')}
                          >
                            {t('Reload')}
                          </button>
                          <button
                            className="button subtle small"
                            onClick={() => {
                              if (
                                window.confirm(
                                  t('Remove {name} from the band session?', {
                                    name: peer.name || t('unnamed'),
                                  }),
                                )
                              )
                                void commandPeer(peer.id, 'kick');
                            }}
                          >
                            {t('Remove')}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {stats && (
          <dl className="band-stats">
            <dt>{t('Connection')}</dt>
            <dd>{states[stats.state]}</dd>
            {role === 'slave' && (
              <>
                <dt>{t('Song')}</dt>
                <dd className={follow?.state === 'error' ? 'band-error' : undefined}>
                  {follow?.name ? `${follow.name} · ${followText}` : followText}
                </dd>
              </>
            )}
            <dt>{t('Shortest round trip')}</dt>
            <dd>{ms(stats.estimate?.rtt)}</dd>
            <dt>{t('Uncertainty')}</dt>
            <dd>{ms(stats.estimate?.spread)}</dd>
            <dt>{t('Heartbeat delay (last / max.)')}</dt>
            <dd>
              {ms(stats.heartbeatDelay)} / {ms(stats.heartbeatDelayMax)}
            </dd>
            {outputLatency != null && (
              <>
                <dt>{t('Audio output latency')}</dt>
                <dd>{ms(outputLatency)}</dd>
              </>
            )}
          </dl>
        )}
        {role !== 'master' && (
          <div className="band-my-track">
            <label>
              {t('My score track')}
              <select
                value={myTrack.kind}
                onChange={(e) => changeMyTrack({ kind: e.target.value as StemKind | '' })}
              >
                {kinds.map(([kind, label]) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Track name contains (optional)')}
              <input
                value={myTrack.name}
                maxLength={40}
                placeholder={t('e.g. Lead')}
                onChange={(e) => changeMyTrack({ name: e.target.value })}
              />
            </label>
          </div>
        )}
        {role === 'slave' && (
          <label className="check">
            <input type="checkbox" checked={localAudio} onChange={(e) => setLocalAudio(e.target.checked)} />
            {t(
              'Sound on this device too (otherwise only picture, notes and lyrics follow the master, and the separated tracks are not transferred)',
            )}
            {stemsLoading && <small>{t('Loading the separated tracks …')}</small>}
          </label>
        )}
        {stats && (
          <>
            <strong>{t('Clock test')}</strong>
            <div className="score-controls">
              <label className="check">
                <input type="checkbox" checked={flash} onChange={(e) => setFlash(e.target.checked)} />
                {t('Flash every second')}
              </label>
              <label className="check">
                <input type="checkbox" checked={click} onChange={(e) => setClick(e.target.checked)} />
                {t('Click every second')}
              </label>
            </div>
            <SyncSignal flash={flash} click={click} onLatency={setOutputLatency} />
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

/** Flashes and/or clicks at every full second of session time; the number is the second (0–99). */
function SyncSignal({
  flash,
  click,
  onLatency,
}: {
  flash: boolean;
  click: boolean;
  onLatency: (ms: number | null) => void;
}) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!flash || !box) return;
    let frame = 0;
    const draw = () => {
      const now = bandClock();
      const phase = now == null ? 1000 : ((now % 1000) + 1000) % 1000;
      box.dataset.on = String(phase < 120);
      box.textContent = now == null ? '–' : String(Math.floor(now / 1000) % 100);
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [flash, box]);

  useEffect(() => {
    if (!click) return;
    const ctx = new AudioContext();
    void ctx.resume();
    onLatency((ctx.outputLatency || ctx.baseLatency || 0) * 1000);
    let scheduled = -1;
    // Each click is placed on the audio clock shortly before it is due.
    const timer = setInterval(() => {
      const now = bandClock();
      if (now == null) return;
      const next = Math.ceil(now / 1000) * 1000;
      if (next === scheduled || next - now > 300) return;
      const when = ctx.currentTime + (next - now) / 1000;
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      tone.frequency.value = Math.round(next / 1000) % 4 === 0 ? 1760 : 1320;
      gain.gain.setValueAtTime(0.5, when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.04);
      tone.connect(gain).connect(ctx.destination);
      tone.start(when);
      tone.stop(when + 0.05);
      scheduled = next;
    }, 50);
    return () => {
      clearInterval(timer);
      void ctx.close();
      onLatency(null);
    };
  }, [click, onLatency]);

  return flash ? <div ref={setBox} className="band-signal" data-on="false" aria-hidden="true" /> : null;
}
