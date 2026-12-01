import { useState, type ReactNode } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { defaultSettings, models, devices, type GlobalSettings } from './globalSettings';
import { LANGUAGES, setLanguage, t, useLanguage } from './i18n';
import { androidPreview } from './platform';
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
  /** Audio output (browser, native, ASIO), owned by the app like MIDI. */
  audio?: ReactNode;
}) {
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
        <section className="heading">
          <div>
            <h1>{t('Global settings')}</h1>
            <p>{t('These settings apply to all projects and are kept after a restart.')}</p>
          </div>
        </section>
        {loadError && (
          <p className="analysis-error" role="alert">
            {loadError}
          </p>
        )}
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
        {audio}
        {midi}
        <BandSyncLab />
        {isTauri() && <JamSettings />}
        {webAccess}
        {/* The analysis models (stems, note detection) are not part of the Android version. */}
        {!androidPreview && (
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
    </main>
  );
}
