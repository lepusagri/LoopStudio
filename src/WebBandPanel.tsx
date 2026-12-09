import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { StemKind } from './analysisTrack';
import { joinMaster, leaveSession, setLocalAudio, useBandSession } from './bandSession';
import { t } from './i18n';
import { loadMyTrack, saveMyTrack, type MyTrack } from './myTrack';
import { webBandPort } from './webClient';
import { useSwipeToClose } from './PhoneUi';

/** Same key as on the tablets (BandSyncLab). */
const NAME_KEY = 'loopstudio.band.deviceName';
function storedName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

/** Joins the master's band session from a browser. Resolves false without a running session. */
export async function joinWebBand(name: string): Promise<boolean> {
  const port = await webBandPort();
  if (!port) return false;
  return joinMaster(`${location.hostname}:${port}`, name);
}

/** Band session in a browser: join or leave, own sound, own score track. */
export function WebBandPanel({ onClose }: { onClose: () => void }) {
  const band = useBandSession();
  const [name, setName] = useState(storedName);
  const [myTrack, setMyTrack] = useState<MyTrack>(loadMyTrack);
  const [error, setError] = useState('');
  // On phones a sheet from below that a finger pulls down again.
  const sheet = useSwipeToClose<HTMLElement>(true, onClose);
  useEffect(() => {
    try {
      localStorage.setItem(NAME_KEY, name);
    } catch {
      // The name is only a convenience.
    }
  }, [name]);
  function changeMyTrack(patch: Partial<MyTrack>) {
    const next = { ...myTrack, ...patch };
    setMyTrack(next);
    saveMyTrack(next);
  }
  async function join() {
    setError('');
    try {
      if (!(await joinWebBand(name))) setError(t('No band session is running on the master.'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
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
  const connected = band.role === 'slave' && band.stats?.state === 'connected';
  return (
    <div className="web-band-backdrop" onClick={onClose}>
      <section
        ref={sheet}
        className="instrument-card web-band"
        role="dialog"
        aria-label={t('Band session')}
        onClick={(event) => event.stopPropagation()}
      >
        <span className="sheet-grip" aria-hidden="true" />
        <div className="instrument-toolbar">
          <h2>{t('Band session')}</h2>
          <button className="button subtle" aria-label={t('Close')} onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <p className="analysis-hint">
          {t(
            'The master chooses the song and controls playback; this browser follows. Your score track and the sound on this device are up to you.',
          )}
        </p>
        <label>
          {t('Name in the band')}
          <input
            value={name}
            maxLength={40}
            placeholder={t('e.g. Bass')}
            disabled={band.role !== 'off'}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label>
          {t('My score track')}
          <select
            value={myTrack.kind}
            onChange={(event) => changeMyTrack({ kind: event.target.value as StemKind | '' })}
          >
            {kinds.map(([kind, label]) => (
              <option key={kind} value={kind}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {band.role === 'slave' && (
          <label className="check">
            <input
              type="checkbox"
              checked={band.localAudio}
              onChange={(event) => setLocalAudio(event.target.checked)}
            />
            {t('Sound on this device too')}
          </label>
        )}
        {band.role === 'slave' && (
          <p role="status">
            {!connected
              ? t('Band session: connection lost, reconnecting …')
              : band.follow
                ? band.follow.state === 'error'
                  ? t('Band session: {name} could not be loaded', { name: band.follow.name }) +
                    (band.follow.error ? ` – ${band.follow.error}` : '')
                  : t('Following the master · {name}', { name: band.follow.name })
                : t('Following the master')}
          </p>
        )}
        <div className="project-actions">
          {band.role === 'off' ? (
            <button className="button light" onClick={() => void join()}>
              {t('Join')}
            </button>
          ) : (
            <button className="button subtle" onClick={leaveSession}>
              {t('Leave')}
            </button>
          )}
        </div>
        {(error || band.error) && (
          <p className="analysis-error" role="alert">
            {error || band.error}
          </p>
        )}
      </section>
    </div>
  );
}
