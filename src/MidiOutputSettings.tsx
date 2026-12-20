import { useCallback, useEffect, useState } from 'react';
import { t } from './i18n';
import { listMidiOutputs, MAX_LEAD_MS, midiOutputPossible, type MidiOutPrefs } from './midiOutput';

type Props = {
  prefs: MidiOutPrefs;
  onPrefs: (prefs: MidiOutPrefs) => void;
  /** Output names of the open song's MIDI tracks, shown even before they have a port. */
  used: string[];
};

/** Global settings → MIDI → outputs: which port each output name of the projects goes to. */
export function MidiOutputSettings({ prefs, onPrefs, used }: Props) {
  const [ports, setPorts] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [added, setAdded] = useState('');
  const refresh = useCallback(() => {
    if (!midiOutputPossible) return;
    listMidiOutputs().then(
      (list) => {
        setPorts(list);
        setError('');
      },
      (e) => {
        setPorts([]);
        setError(String(e));
      },
    );
  }, []);
  useEffect(refresh, [refresh]);
  const names = [...new Set([...used, ...Object.keys(prefs.ports)])]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
  const setPort = (name: string, port: string) => {
    const next = { ...prefs.ports };
    if (port) next[name] = port;
    else delete next[name];
    onPrefs({ ...prefs, ports: next });
  };
  const setLead = (name: string, ms: number) =>
    onPrefs({
      ...prefs,
      lead: { ...prefs.lead, [name]: Math.round(Math.min(MAX_LEAD_MS, Math.max(0, ms || 0))) },
    });
  const remove = (name: string) => {
    const nextPorts = { ...prefs.ports },
      nextLead = { ...prefs.lead };
    delete nextPorts[name];
    delete nextLead[name];
    onPrefs({ ...prefs, ports: nextPorts, lead: nextLead });
  };
  const add = () => {
    const name = added.trim().slice(0, 80);
    if (!name) return;
    setAdded('');
    onPrefs({ ...prefs, ports: { ...prefs.ports, [name]: prefs.ports[name] ?? ports?.[0] ?? '' } });
  };
  return (
    <section className="instrument-card midi-settings midi-out-settings">
      <div className="instrument-toolbar">
        <strong>{t('MIDI outputs')}</strong>
        {midiOutputPossible && (
          <button className="button subtle small" onClick={refresh}>
            {t('Search again')}
          </button>
        )}
      </div>
      {!midiOutputPossible ? (
        <p>{t('Sending MIDI is not available in this version of the app yet.')}</p>
      ) : (
        <>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={prefs.enabled}
              onChange={(e) => onPrefs({ ...prefs, enabled: e.target.checked })}
            />
            {t('Send the MIDI tracks of a song while it plays')}
          </label>
          <p>
            {t(
              'MIDI tracks name an output such as “FM3”. Choose here which MIDI port of this device it is. MIDI only goes to external devices; nothing of it sounds in LoopStudio.',
            )}
          </p>
          {error && <p className="analysis-error">{error}</p>}
          {ports && !ports.length && !error && (
            <p>{t('No MIDI output found. Plug in a device and search again.')}</p>
          )}
          <div className="midi-out-table">
            {names.map((name) => {
              const port = prefs.ports[name] ?? '';
              const missing = !!port && !!ports && !ports.includes(port);
              return (
                <div key={name} className="midi-out-row">
                  <strong>{name}</strong>
                  <label>
                    <small>{t('MIDI port')}</small>
                    <select value={port} onChange={(e) => setPort(name, e.target.value)}>
                      <option value="">{t('– do not send –')}</option>
                      {missing && <option value={port}>{t('{port} (not connected)', { port })}</option>}
                      {(ports ?? []).map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <small>{t('Send earlier (ms)')}</small>
                    <input
                      type="number"
                      min={0}
                      max={MAX_LEAD_MS}
                      step={5}
                      value={prefs.lead[name] ?? 0}
                      onChange={(e) => setLead(name, Number(e.target.value))}
                    />
                  </label>
                  <button
                    className="button subtle small"
                    disabled={used.includes(name)}
                    title={used.includes(name) ? t('The open song uses this output.') : undefined}
                    onClick={() => remove(name)}
                  >
                    {t('Remove')}
                  </button>
                </div>
              );
            })}
          </div>
          <div className="midi-out-add">
            <input
              type="text"
              value={added}
              maxLength={80}
              placeholder={t('New output, e.g. FM3')}
              onChange={(e) => setAdded(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') add();
              }}
            />
            <button className="button subtle small" disabled={!added.trim()} onClick={add}>
              {t('Add output')}
            </button>
          </div>
          <small>
            {t(
              '“Send earlier” makes up for the time a device needs to switch, so the new sound is there on the beat.',
            )}
          </small>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={prefs.chase}
              onChange={(e) => onPrefs({ ...prefs, chase: e.target.checked })}
            />
            {t('After a jump, send the program and controller values in effect at the new place')}
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={prefs.asBandMember}
              onChange={(e) => onPrefs({ ...prefs, asBandMember: e.target.checked })}
            />
            {t('Send also as a member of a band session (when the device hangs on this tablet)')}
          </label>
        </>
      )}
      <div className="midi-out-row">
        <label>
          <small>{t('Scene marks: change the sound earlier (ms)')}</small>
          <input
            type="number"
            min={0}
            max={MAX_LEAD_MS}
            step={5}
            value={prefs.sceneLead}
            onChange={(e) =>
              onPrefs({
                ...prefs,
                sceneLead: Math.round(Math.min(MAX_LEAD_MS, Math.max(0, Number(e.target.value) || 0))),
              })
            }
          />
        </label>
      </div>
      <small>
        {t(
          'Scene marks in the song switch the guitar sound inside LoopStudio; this lead time makes the new scene sound on the beat.',
        )}
      </small>
    </section>
  );
}
