import { useState, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { defaultSettings, models, devices, type GlobalSettings } from './globalSettings';
import { LANGUAGES, setLanguage, t, useLanguage } from './i18n';
import { BandSyncLab } from './BandSyncLab';
import { JamSettings } from './JamSettings';
export function GlobalSettingsPanel({
  settings,
  onSave,
  loadError,
  midi,
  audio,
  webAccess,
}: {
  settings: GlobalSettings;
  onSave: (settings: GlobalSettings) => Promise<void>;
  loadError: string;
  /** MIDI control section, owned by the app because the inputs stay connected everywhere. */
  midi?: ReactNode;
  /** Web access: practising with this device's projects in browsers. */
  webAccess?: ReactNode;
  /** Audio output (browser, native, ASIO) or recording inputs, owned by the app like MIDI. */
  audio?: (part: AudioPart) => ReactNode;
}) {
  const [section, setSection] = useState<SectionId>(rememberedSection);
  function choose(id: SectionId) {
    setSection(id);
    try {
      localStorage.setItem(SECTION_KEY, id);
    } catch {
      // Only a convenience: without storage the panel opens on the first section.
    }
  }
  const groups = sectionGroups().map((group) => ({
    ...group,
    items: group.items.filter((item) => item.id !== 'jam' || isTauri()),
  }));
  const current =
    groups.flatMap((group) => group.items).find((item) => item.id === section) ?? groups[0].items[0];
  const language = useLanguage();
  const [installing, setInstalling] = useState(false),
    [installMessage, setInstallMessage] = useState('');
  async function installModels() {
    setInstalling(true);
    setInstallMessage(t('Downloading and checking the standard models. This can take a few minutes …'));
    try {
      await invoke('install_standard_models');
      setInstallMessage(t('The standard models are ready. Please restart LoopStudio.'));
    } catch (e) {
      setInstallMessage(String(e));
    } finally {
      setInstalling(false);
    }
  }
  const [draft, setDraft] = useState<GlobalSettings>({ ...settings, modelPaths: { ...settings.modelPaths } }),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  function change(values: Partial<GlobalSettings>) {
    setDraft((old) => ({ ...old, ...values }));
    setSaved(false);
    setError('');
  }
  async function save() {
    setBusy(true);
    setError('');
    try {
      await onSave(draft);
      setSaved(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function chooseModel() {
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: t('MuScriptor model'), extensions: ['safetensors'] }],
      });
      if (typeof path === 'string')
        change({ modelPaths: { ...draft.modelPaths, [draft.transcriber]: path } });
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <main>
      <header className="topbar">
        <div className="breadcrumb">
          LoopStudio <span>/</span> <strong>{t('Global settings')}</strong>
        </div>
      </header>
      <div className="workspace settings-workspace">
        <div className="settings-layout">
          <nav className="settings-nav" aria-label={t('Settings areas')}>
            {groups.map((group) => (
              <div key={group.label} className="settings-nav-group">
                <span className="settings-nav-label">{group.label}</span>
                {group.items.map((item) => (
                  <button
                    key={item.id}
                    className={item.id === current.id ? 'settings-nav-item active' : 'settings-nav-item'}
                    aria-current={item.id === current.id ? 'page' : undefined}
                    onClick={() => choose(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="settings-content">
            <section className="heading">
              <div>
                <h1>{current.label}</h1>
                <p>{current.intro}</p>
              </div>
            </section>
            {loadError && (
              <p className="analysis-error" role="alert">
                {loadError}
              </p>
            )}
            {current.id === 'general' && (
              <section className="instrument-card">
                <div className="instrument-toolbar">
                  <strong>{t('Language')}</strong>
                </div>
                <div className="score-controls" role="radiogroup" aria-label={t('Language')}>
                  {LANGUAGES.map((item) => (
                    <button
                      key={item.id}
                      role="radio"
                      aria-checked={language === item.id}
                      className={language === item.id ? 'button light' : 'button subtle'}
                      onClick={() => setLanguage(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <p>{t('Changes the whole app at once, including messages from analysis and tools.')}</p>
              </section>
            )}
            {current.id === 'playback' && audio?.('playback')}
            {current.id === 'recording' && audio?.('recording')}
            {current.id === 'midi' && midi}
            {current.id === 'band' && <BandSyncLab />}
            {current.id === 'web' && webAccess}
            {current.id === 'jam' && <JamSettings />}
            {current.id === 'models' && (
              <>
                <section className="instrument-card">
                  <div className="instrument-toolbar">
                    <strong>{t('Pick out instruments')}</strong>
                  </div>
                  <div className="settings-fields">
                    <label>
                      {t('Model for note detection')}
                      <select
                        disabled={busy}
                        value={draft.transcriber}
                        onChange={(e) => change({ transcriber: e.target.value })}
                      >
                        {Object.entries(models).map(([value, label]) => (
                          <option key={value} value={value}>
                            {t(label)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t('Processing')}
                      <select
                        disabled={busy}
                        value={draft.device}
                        onChange={(e) => change({ device: e.target.value })}
                      >
                        {Object.entries(devices).map(([value, label]) => (
                          <option key={value} value={value}>
                            {t(label)}
                          </option>
                        ))}
                      </select>
                    </label>
                    {draft.transcriber !== 'basic-pitch' && (
                      <>
                        <label>
                          {t('Local model file for {model}', { model: t(models[draft.transcriber]) })}
                          <input
                            readOnly
                            value={draft.modelPaths[draft.transcriber] || ''}
                            placeholder={t('Use the existing model cache')}
                          />
                        </label>
                        <div className="score-controls">
                          <button
                            className="button subtle"
                            disabled={busy || !isTauri()}
                            onClick={() => void chooseModel()}
                          >
                            {t('Choose file')}
                          </button>
                          <button
                            className="button subtle"
                            disabled={busy || !draft.modelPaths[draft.transcriber]}
                            onClick={() => {
                              const paths = { ...draft.modelPaths };
                              delete paths[draft.transcriber];
                              change({ modelPaths: paths });
                            }}
                          >
                            {t('Use model cache')}
                          </button>
                        </div>
                        <p>
                          {t(
                            'Without a local file the existing model cache is used, or the model is downloaded on first use. MuScriptor needs approved model access on Hugging Face (CC BY-NC 4.0).',
                          )}
                        </p>
                      </>
                    )}
                    <label>
                      {t('Hugging Face token')}
                      <input
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                        value={draft.hfToken}
                        onChange={(e) => change({ hfToken: e.target.value })}
                        placeholder={t('Optional access token')}
                      />
                    </label>
                    <small>
                      {t(
                        'Stored encrypted for your Windows user account in the Windows app. To remove it, clear the field and save.',
                      )}
                    </small>
                  </div>
                  <div className="score-controls">
                    <button className="button light" disabled={busy} onClick={() => void save()}>
                      {busy ? t('Saving …') : t('Save settings')}
                    </button>
                    <button
                      className="button subtle"
                      disabled={busy}
                      onClick={() => change({ ...defaultSettings, modelPaths: {} })}
                    >
                      {t('Restore defaults')}
                    </button>
                    <span role="status">{saved ? t('Saved. Used for the next analysis.') : ''}</span>
                  </div>
                  {error && (
                    <p className="analysis-error" role="alert">
                      {error}
                    </p>
                  )}
                </section>
                <section className="instrument-card">
                  <div className="instrument-toolbar">
                    <strong>{t('Set up standard models')}</strong>
                  </div>
                  <p>
                    {t(
                      'For the light installation: download stem separation, tab OMR and fingering (about 450 MB). The offline installation already contains these models. MuScriptor stays separate.',
                    )}
                  </p>
                  <button
                    className="button subtle"
                    disabled={!isTauri() || installing}
                    onClick={() => void installModels()}
                  >
                    {installing ? t('Setting up models …') : t('Download / check standard models')}
                  </button>
                  {installMessage && <p role="status">{installMessage}</p>}
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

export type AudioPart = 'playback' | 'recording';
type SectionId = 'general' | AudioPart | 'midi' | 'band' | 'web' | 'jam' | 'models';
const SECTION_KEY = 'loopstudio.settings.section';
const SECTION_IDS: SectionId[] = ['general', 'playback', 'recording', 'midi', 'band', 'web', 'jam', 'models'];

function rememberedSection(): SectionId {
  try {
    const saved = localStorage.getItem(SECTION_KEY);
    return SECTION_IDS.find((id) => id === saved) ?? 'general';
  } catch {
    return 'general';
  }
}

function sectionGroups(): { label: string; items: { id: SectionId; label: string; intro: string }[] }[] {
  return [
    {
      label: t('App'),
      items: [{ id: 'general', label: t('General'), intro: t('Language of the app.') }],
    },
    {
      label: t('Audio'),
      items: [
        {
          id: 'playback',
          label: t('Playback'),
          intro: t('How LoopStudio plays the sound: through the browser, natively or with ASIO.'),
        },
        { id: 'recording', label: t('Recording'), intro: t('Inputs for takes and live monitoring.') },
        { id: 'midi', label: t('MIDI control'), intro: t('Assign foot switches and controllers.') },
      ],
    },
    {
      label: t('Playing together'),
      items: [
        { id: 'band', label: t('Band session'), intro: t('Pair tablets in the WLAN as master and slaves.') },
        {
          id: 'web',
          label: t('Web access'),
          intro: t('Practise in a browser with the projects of this device.'),
        },
        { id: 'jam', label: t('Jam over the network'), intro: t('Rehearsals and lessons over JackTrip.') },
      ],
    },
    {
      label: t('Analysis'),
      items: [
        {
          id: 'models',
          label: t('Models and detection'),
          intro: t('Models for note detection and stem separation.'),
        },
      ],
    },
  ];
}
