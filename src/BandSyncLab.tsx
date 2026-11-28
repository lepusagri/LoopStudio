import { invoke, isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { BAND_PORT, BandClient, hubUrl, type BandStats } from './bandSync';
import { t } from './i18n';

type Peer = {
  id: number;
  name: string;
  address: string;
  rtt: number | null;
  spread: number | null;
  samples: number;
  seenMsAgo: number;
};
type HostInfo = { port: number; addresses: string[]; peers: Peer[] };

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

/**
 * Prototype of the band session: one device starts the hub, the others join, and every device
 * flashes or clicks on each full second of the shared session clock. Side by side (or filmed),
 * the flashes show how closely the devices follow each other.
 */
export function BandSyncLab() {
  const [name, setName] = useState(storedName);
  const [host, setHost] = useState<HostInfo | null>(null);
  const [address, setAddress] = useState('');
  const [stats, setStats] = useState<BandStats | null>(null);
  const [error, setError] = useState('');
  const [flash, setFlash] = useState(true);
  const [click, setClick] = useState(false);
  const [outputLatency, setOutputLatency] = useState<number | null>(null);
  const client = useRef<BandClient | null>(null);
  const hosting = host !== null;

  function join(url: string) {
    client.current?.close();
    const next = new BandClient(url, name.trim() || t('unnamed'), setStats);
    client.current = next;
    next.connect();
  }
  function leave() {
    client.current?.close();
    client.current = null;
    setStats(null);
  }
  async function startHost() {
    setError('');
    try {
      const info = await invoke<HostInfo>('band_host_start', { port: BAND_PORT });
      setHost(info);
      // The master's own interface is a client of its hub like every other device.
      join(`ws://127.0.0.1:${info.port}/session`);
    } catch (e) {
      setError(String(e));
    }
  }
  async function stopHost() {
    leave();
    try {
      await invoke('band_host_stop');
    } catch (e) {
      setError(String(e));
    }
    setHost(null);
  }
  function joinAddress() {
    setError('');
    const url = hubUrl(address);
    if (!url) setError(t('Enter a valid address.'));
    else join(url);
  }

  // A hub keeps running while the settings are closed; show it again when they reopen.
  useEffect(() => {
    if (!isTauri()) return;
    invoke<HostInfo | null>('band_host_status')
      .then((info) => {
        if (!info) return;
        setHost(info);
        if (!client.current) join(`ws://127.0.0.1:${info.port}/session`);
      })
      .catch(() => {});
    return () => {
      client.current?.close();
      client.current = null;
    };
    // Only on opening the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!hosting) return;
    const timer = setInterval(() => {
      invoke<HostInfo | null>('band_host_status')
        .then((info) => info && setHost(info))
        .catch(() => {});
    }, 1000);
    return () => clearInterval(timer);
  }, [hosting]);

  useEffect(() => {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      // Storage may be unavailable; the name is only a convenience.
    }
  }, [name]);

  const states = { connecting: t('connecting'), connected: t('connected'), closed: t('disconnected') };

  return (
    <section className="instrument-card band-lab">
      <div className="instrument-toolbar">
        <strong>{t('Band session (prototype)')}</strong>
      </div>
      <div className="settings-fields">
        <p>
          {t(
            'Measures how closely this device follows the clock of a master device in the same WLAN. Start one device as master, join from the others, then compare the flashes or clicks side by side. Keep this page open during the test.',
          )}
        </p>
        <label>
          {t('Device name')}
          <input
            value={name}
            maxLength={60}
            placeholder={t('e.g. Guitar tablet')}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {!hosting && !stats && (
          <label>
            {t('Address of the master')}
            <input
              value={address}
              inputMode="decimal"
              placeholder="192.168.1.20"
              onChange={(e) => setAddress(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && joinAddress()}
            />
          </label>
        )}
        <div className="score-controls">
          {!hosting && !stats && (
            <>
              <button className="button light" disabled={!isTauri()} onClick={() => void startHost()}>
                {t('Start as master')}
              </button>
              <button className="button subtle" onClick={joinAddress}>
                {t('Join')}
              </button>
            </>
          )}
          {hosting && (
            <button className="button subtle" onClick={() => void stopHost()}>
              {t('Stop master')}
            </button>
          )}
          {!hosting && stats && (
            <button className="button subtle" onClick={leave}>
              {t('Leave')}
            </button>
          )}
        </div>
        {host && (
          <div className="band-host">
            <strong>
              {host.addresses.length
                ? t('Master address: {address}', {
                    address: host.addresses.map((a) => `${a}:${host.port}`).join(', '),
                  })
                : t('No network address found. Is the device in a WLAN?')}
            </strong>
            <table className="band-peers">
              <thead>
                <tr>
                  <th>{t('Device name')}</th>
                  <th>{t('IP address')}</th>
                  <th>{t('Shortest round trip')}</th>
                  <th>{t('Uncertainty')}</th>
                  <th>{t('Clock samples')}</th>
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
                    <td>{ms(peer.rtt)}</td>
                    <td>{ms(peer.spread)}</td>
                    <td>{peer.samples}</td>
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
            <dt>{t('Clock samples')}</dt>
            <dd>{stats.estimate?.samples ?? 0}</dd>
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
        {stats && (
          <>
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
            <SyncSignal client={client} flash={flash} click={click} onLatency={setOutputLatency} />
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
  client,
  flash,
  click,
  onLatency,
}: {
  client: RefObject<BandClient | null>;
  flash: boolean;
  click: boolean;
  onLatency: (ms: number | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!flash) return;
    let frame = 0;
    const draw = () => {
      const now = client.current?.sessionNow() ?? null;
      const element = box.current;
      if (element) {
        const phase = now == null ? 1000 : ((now % 1000) + 1000) % 1000;
        element.dataset.on = String(phase < 120);
        element.textContent = now == null ? '–' : String(Math.floor(now / 1000) % 100);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [flash, client]);

  useEffect(() => {
    if (!click) return;
    const ctx = new AudioContext();
    void ctx.resume();
    onLatency((ctx.outputLatency || ctx.baseLatency || 0) * 1000);
    let scheduled = -1;
    // Each click is placed on the audio clock shortly before it is due.
    const timer = setInterval(() => {
      const now = client.current?.sessionNow() ?? null;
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
  }, [click, client, onLatency]);

  return flash ? <div ref={box} className="band-signal" data-on="false" aria-hidden="true" /> : null;
}
