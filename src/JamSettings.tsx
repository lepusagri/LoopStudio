import { useState } from 'react';
import { Copy } from 'lucide-react';
import {
  jacktripCommand,
  lostPercent,
  setJamOptions,
  startJam,
  stopJam,
  useJamSession,
  type JamRole,
} from './jam';
import { t } from './i18n';

/**
 * Jam session settings: connect to the other side (LoopStudio or JackTrip), choose what is sent
 * and how much network audio is buffered, and see how the connection runs.
 */
export function JamSettings() {
  const jam = useJamSession();
  const { options, session, status } = jam;
  const [copied, setCopied] = useState(false);
  const running = session != null;
  const command = jacktripCommand(options, jam.rate);
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Without clipboard access the command stays readable to copy by hand.
    }
  }
  const roles: [JamRole, string][] = [
    ['server', t('Wait for the other side')],
    ['client', t('Connect to the other side')],
  ];
  return (
    <section className="instrument-card jam-settings">
      <div className="instrument-toolbar">
        <strong>{t('Jam session over the network')}</strong>
        <small className="jam-plugin">
          {jam.installed === false ? t('Plugin loopstudio-jam not installed') : t('Plugin loopstudio-jam')}
        </small>
      </div>
      <div className="settings-fields">
        <p>
          {t(
            'Play together with people in other places. The other side can use LoopStudio or plain JackTrip. The plugin only runs during a session.',
          )}
        </p>
        <div className="jam-group">
          <small>{t('Connection')}</small>
          <div className="score-controls" role="radiogroup" aria-label={t('Connection')}>
            {roles.map(([role, label]) => (
              <button
                key={role}
                role="radio"
                aria-checked={options.role === role}
                disabled={running}
                className={options.role === role ? 'button light' : 'button subtle'}
                onClick={() => void setJamOptions({ role })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="jam-address">
          {options.role === 'client' && (
            <label>
              {t('Address of the other side')}
              <input
                value={options.host}
                disabled={running}
                placeholder={t('e.g. jam.example.org or 84.152.17.3')}
                onChange={(e) => void setJamOptions({ host: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && !running && void startJam()}
              />
            </label>
          )}
          <label className="jam-port">
            {t('Port')}
            <input
              type="number"
              min="1"
              max="65535"
              value={options.port}
              disabled={running}
              onChange={(e) =>
                void setJamOptions({ port: Math.max(1, Math.min(65535, +e.target.value || 4464)) })
              }
            />
          </label>
        </div>
        <div className="jam-group">
          <small>{t('What is sent')}</small>
          <div className="jam-choices" role="radiogroup" aria-label={t('What is sent')}>
            <button
              role="radio"
              aria-checked={!options.sendSong}
              className={`jam-choice ${!options.sendSong ? 'selected' : ''}`}
              onClick={() => void setJamOptions({ sendSong: false })}
            >
              <strong>{t('Only my playing')}</strong>
              <small>{t('Rehearsal: everyone has the song themselves')}</small>
            </button>
            <button
              role="radio"
              aria-checked={options.sendSong}
              className={`jam-choice ${options.sendSong ? 'selected' : ''}`}
              onClick={() => void setJamOptions({ sendSong: true })}
            >
              <strong>{t('Song and my playing')}</strong>
              <small>{t('Lesson: the teacher does not need the project')}</small>
            </button>
          </div>
        </div>
        <label>
          <span className="jam-range-label">
            <span>{t('Buffer (smaller = less delay, larger = fewer dropouts)')}</span>
            <strong>{options.bufferMs} ms</strong>
          </span>
          <input
            type="range"
            min="2"
            max="40"
            step="1"
            value={options.bufferMs}
            onChange={(e) => void setJamOptions({ bufferMs: +e.target.value })}
          />
        </label>
        <details className="jam-advanced">
          <summary>
            {t('Advanced: packets of {frames} frames · {bits} bit', {
              frames: options.frames,
              bits: options.bits,
            })}
          </summary>
          <div className="jam-address">
            <label>
              {t('Frames per packet')}
              <select
                value={options.frames}
                disabled={running}
                onChange={(e) => void setJamOptions({ frames: +e.target.value })}
              >
                {[32, 64, 128, 256, 512].map((frames) => (
                  <option key={frames} value={frames}>
                    {frames}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Bits per sample')}
              <select
                value={options.bits}
                disabled={running}
                onChange={(e) => void setJamOptions({ bits: +e.target.value === 32 ? 32 : 16 })}
              >
                <option value={16}>16</option>
                <option value={32}>32</option>
              </select>
            </label>
          </div>
          <small>{t('Both sides must use the same values and the same sample rate.')}</small>
        </details>
        <div className="score-controls">
          {running ? (
            <button className="button subtle" onClick={() => void stopJam()}>
              {t('End session')}
            </button>
          ) : (
            <button
              className="button light"
              disabled={jam.starting || jam.installed === false}
              onClick={() => void startJam()}
            >
              {jam.starting ? t('Starting …') : options.role === 'server' ? t('Wait') : t('Connect')}
            </button>
          )}
        </div>
        <small>
          {t(
            'Needs the native audio engine (Native or ASIO) and an open song. What you hear of your input live is sent: switch on the headphones button for your input under Sound.',
          )}
        </small>
        {jam.error && (
          <p className="analysis-error" role="alert">
            {jam.error}
          </p>
        )}
        {running && (
          <div className="jam-running">
            <strong>
              {status?.connected
                ? t('Connected with {peer}', { peer: status.peer ?? '' })
                : options.role === 'server'
                  ? t('Waiting on port {port} …', { port: jam.localPort ?? options.port })
                  : t('Connecting to {host} …', { host: options.host })}
            </strong>
            {status?.problem && <p className="analysis-error">{status.problem}</p>}
            <dl className="jam-stats">
              <div>
                <dt>{t('Buffer')}</dt>
                <dd>{status ? `${Math.round(status.bufferedMs)} ms` : '–'}</dd>
              </div>
              <div>
                <dt>{t('Lost')}</dt>
                <dd>{`${lostPercent(status).toFixed(1)} %`}</dd>
              </div>
              <div>
                <dt>{t('Dropouts')}</dt>
                <dd>{status?.underruns ?? 0}</dd>
              </div>
              <div>
                <dt>{t('Sample rate')}</dt>
                <dd>{jam.rate ? `${jam.rate} Hz` : '–'}</dd>
              </div>
            </dl>
          </div>
        )}
        <div className="jam-group">
          <small>{t('Other side without LoopStudio: start JackTrip like this')}</small>
          <div className="jam-command">
            <code>{command}</code>
            <button className="button subtle small" onClick={() => void copy()} title={t('Copy')}>
              <Copy size={13} /> {copied ? t('Copied') : t('Copy')}
            </button>
          </div>
          <small>
            {options.role === 'server'
              ? t(
                  'Whoever waits must open UDP port {port} in the router. Replace <IP> with this computer’s internet address.',
                  {
                    port: options.port,
                  },
                )
              : t('The other side waits and must open UDP port {port} in its router.', {
                  port: options.port,
                })}
          </small>
        </div>
      </div>
    </section>
  );
}
