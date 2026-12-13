import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { Check, FileAudio, FileMusic, FileText, Search, Server, X } from 'lucide-react';
import type { NewProject } from './projects';
import { mediaFileName } from './projects';
import type { CreateFrom } from './ProjectHome';
import { JellyfinDialog, type JellyfinFetched } from './JellyfinDialog';
import { LrclibSearch } from './LrclibSearch';
import { MAX_LYRICS_LENGTH, parseLyrics, summarizeLyrics } from './lyrics';
import { readLyricsFile } from './lyricsFile';
import { stageMedia } from './stageMedia';
import { fileAccept, mobileApp } from './platform';
import { t } from './i18n';

/** Why the wizard opened: a fresh project, a recording to turn into one, or the current session. */
export type WizardOpen = {
  id: number;
  from?: CreateFrom;
  /** The recording open in the studio without a project, taken over with everything set on it. */
  current?: { path: string; name: string };
};

export type ScoreChoice = 'file' | 'detect' | 'later';
export type WizardFinish = { lyricsSync: boolean; score: ScoreChoice; scoreLoaded: boolean };

type Props = {
  start: WizardOpen;
  /** Progress of creating the project, or empty. */
  busy: string;
  error: string;
  /** Creates the project and opens it in the studio; false when that failed. */
  onCreate: (input: NewProject) => Promise<boolean>;
  /** The lyrics of the open project (after creating it). */
  lyrics: string;
  onLyrics: (lyrics: string) => void;
  recordingName: string;
  recordingLength: number;
  /** The automatic lyrics and score sync need the desktop or mobile app. */
  canAutoSync: boolean;
  /** Separating the whole song is offered on the desktop only. */
  canDetect: boolean;
  /** Loads a Guitar Pro or MIDI file into the project; false when it could not be read. */
  onScoreFile: (file: File) => Promise<boolean>;
  onFinish: (choice: WizardFinish) => void;
  onClose: () => void;
};

const MEDIA_EXTENSIONS = [
  'mp3',
  'wav',
  'flac',
  'ogg',
  'm4a',
  'aac',
  'opus',
  'mp4',
  'mkv',
  'webm',
  'mov',
  'm4v',
];
const withoutExtension = (name: string) => name.replace(/\.[^.]+$/, '');

/**
 * Creating a project step by step: name, recording (the project is created here), lyrics and
 * notes. Lyrics and notes can be skipped; the editor opens on the page that has work left.
 */
export function ProjectWizard({
  start,
  busy,
  error,
  onCreate,
  lyrics,
  onLyrics,
  recordingName,
  recordingLength,
  canAutoSync,
  canDetect,
  onScoreFile,
  onFinish,
  onClose,
}: Props) {
  const from = start.from;
  const fromTitle = withoutExtension(
    from?.jellyfin?.name ?? from?.fileName ?? from?.path?.split(/[\\/]/).pop() ?? start.current?.name ?? '',
  );
  const [step, setStep] = useState(1);
  const [name, setName] = useState(fromTitle);
  const [autoName, setAutoName] = useState(fromTitle);
  const [parent, setParent] = useState('');
  const [source, setSource] = useState(from?.jellyfin?.path ?? from?.path ?? start.current?.path ?? '');
  const [jellyfin, setJellyfin] = useState<JellyfinFetched | null>(from?.jellyfin ?? null);
  const [jellyfinOpen, setJellyfinOpen] = useState(false);
  /** A recording copied into app storage (phones): the file name for the project. */
  const [localFile, setLocalFile] = useState<string | null>(
    from?.fileName ? mediaFileName(from.fileName, from.fileName) : null,
  );
  const [sessionKey, setSessionKey] = useState(from?.sessionKey);
  const [staging, setStaging] = useState(false);
  const [localError, setLocalError] = useState('');
  const mediaInput = useRef<HTMLInputElement>(null);
  const inherit = !!start.current;

  const [draft, setDraft] = useState('');
  const [lyricsNotice, setLyricsNotice] = useState('');
  const [lrclib, setLrclib] = useState(false);
  const [lyricsSync, setLyricsSync] = useState(true);
  const lyricsInput = useRef<HTMLInputElement>(null);
  const summary = useMemo(() => summarizeLyrics(parseLyrics(draft)), [draft]);

  const [score, setScore] = useState<ScoreChoice>('file');
  const [scoreFile, setScoreFile] = useState<{ name: string; state: 'loading' | 'ready' | 'failed' } | null>(
    null,
  );
  const scoreInput = useRef<HTMLInputElement>(null);

  // Also on phones: there the folder is not shown, but the project needs it (an empty parent
  // would be a relative path, which iOS answers with "No such file or directory").
  useEffect(() => {
    let active = true;
    if (isTauri())
      void invoke<string>('default_project_dir')
        .then((path) => {
          if (active) setParent(path);
        })
        .catch((e) => {
          if (active) setLocalError(String(e));
        });
    return () => {
      active = false;
    };
  }, []);
  const created = step >= 3;
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && !jellyfinOpen && !lrclib) onClose();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [busy, jellyfinOpen, lrclib, onClose]);

  /** A new recording replaces a name taken from the previous one, never one typed by hand. */
  function takeName(title: string) {
    setName((old) => (!old.trim() || old === autoName ? title : old));
    setAutoName(title);
  }
  async function chooseMedia() {
    setLocalError('');
    if (mobileApp) {
      mediaInput.current?.click();
      return;
    }
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: 'Audio / Video', extensions: MEDIA_EXTENSIONS }],
      });
      if (typeof path !== 'string') return;
      setSource(path);
      setSessionKey(undefined);
      setJellyfin(null);
      setLocalFile(null);
      takeName(withoutExtension(path.split(/[\\/]/).pop()!));
    } catch (e) {
      setLocalError(String(e));
    }
  }
  async function stagePhoneFile(file: File) {
    setLocalError('');
    if (file.size > 512 * 1024 * 1024) {
      setLocalError(t('On Android, recordings up to 512 MB can be used for projects.'));
      return;
    }
    setStaging(true);
    try {
      const path = await stageMedia(file);
      setSource(path);
      setSessionKey(undefined);
      setLocalFile(mediaFileName(file.name, file.name));
      setJellyfin(null);
      takeName(withoutExtension(file.name));
    } catch (e) {
      setLocalError(String(e));
    } finally {
      setStaging(false);
    }
  }
  function pickJellyfin(media: JellyfinFetched) {
    setJellyfinOpen(false);
    setJellyfin(media);
    setLocalFile(null);
    setSource(media.path);
    setSessionKey(undefined);
    setLocalError('');
    takeName(media.name);
  }
  async function create() {
    setLocalError('');
    const input: NewProject = inherit
      ? { name, source, parent, inheritCurrent: true }
      : jellyfin
        ? {
            name,
            source: jellyfin.path,
            parent,
            inheritCurrent: false,
            mediaName: mediaFileName(jellyfin.name, jellyfin.path),
            sessionKey: jellyfin.key,
          }
        : localFile
          ? { name, source, parent, inheritCurrent: false, mediaName: localFile, sessionKey }
          : { name, source, parent, inheritCurrent: false, sessionKey };
    if (await onCreate(input)) {
      // A new project starts with an empty field; a taken-over session keeps its lyrics. (`lyrics`
      // is still the studio's state from before the project was opened.)
      setDraft(inherit ? lyrics : '');
      setStep(3);
    }
  }
  /** Lyrics entered here replace the project's; an empty field leaves them as they are. */
  function keepLyrics() {
    if (draft.trim() && draft !== lyrics) onLyrics(draft.slice(0, MAX_LYRICS_LENGTH));
  }
  async function chooseScore(file: File) {
    setScoreFile({ name: file.name, state: 'loading' });
    const ok = await onScoreFile(file);
    setScoreFile({ name: file.name, state: ok ? 'ready' : 'failed' });
  }
  const offerSync = canAutoSync && summary.lines > 0 && !summary.synced;
  const wantLyricsSync = offerSync && lyricsSync;
  const scoreLoaded = score === 'file' && scoreFile?.state === 'ready';
  function finish() {
    onFinish({ lyricsSync: wantLyricsSync, score, scoreLoaded });
  }
  /** Where finishing leads: straight to practising, or first to the page where work runs. */
  const practiceNext = score !== 'detect' && !(scoreLoaded && canAutoSync) && !wantLyricsSync;
  const finishLabel =
    score === 'detect'
      ? t('Finish: work out the instruments')
      : scoreLoaded && canAutoSync
        ? t('Finish: sync the notes')
        : wantLyricsSync
          ? t('Finish: sync the lyrics')
          : t('Finish: start practising');
  const working = !!busy || staging;
  const fileLabel =
    start.current?.name ?? jellyfin?.name ?? localFile ?? (source ? source.split(/[\\/]/).pop() : '');
  const steps = [
    [t('Name'), t('Project')],
    [t('Recording'), t('Audio or video')],
    [t('Lyrics'), t('optional')],
    [t('Notes'), t('optional')],
  ];
  const canNext =
    step === 1
      ? !!name.trim() && (!isTauri() || !!parent.trim())
      : step === 2
        ? !!source && !working && isTauri()
        : step === 4
          ? score !== 'file' || scoreFile?.state !== 'loading'
          : true;
  const next = () => {
    if (step === 1) setStep(2);
    else if (step === 2) void create();
    else if (step === 3) {
      keepLyrics();
      setStep(4);
    } else finish();
  };
  const skip = () => {
    if (step === 3) setStep(4);
    else onFinish({ lyricsSync: wantLyricsSync, score: 'later', scoreLoaded: false });
  };
  const nextLabel = step === 2 ? t('Create project') : step === 4 ? finishLabel : t('Next');
  const scoreOptions: [ScoreChoice, string, string, string][] = [
    [
      'file',
      t('Import Guitar Pro or MIDI'),
      canAutoSync
        ? t('Choose a file; the notes are then synced with the recording automatically.')
        : t('Choose a file; sync it with the recording on the Notes page.'),
      '',
    ],
    ...(canDetect
      ? [
          [
            'detect',
            t('Work out the instruments'),
            t(
              'Separates the whole song into tracks for the mixer and suggests notes for you to check. Starts on the Notes page.',
            ),
            t('desktop only'),
          ] as [ScoreChoice, string, string, string],
        ]
      : []),
    ['later', t('Later'), t('Go on without notes. Loops and lyrics work without them too.'), ''],
  ];

  return (
    <div className="modal-backdrop wizard-backdrop">
      <section className="wizard" role="dialog" aria-modal="true" aria-label={t('New project')}>
        <header className="wizard-head">
          <div className="wizard-title">
            <h2>{inherit ? t('Take over the current practice session') : t('New project')}</h2>
            <span className="wizard-count">{t('Step {n} of 4', { n: step })}</span>
            <button
              className="button subtle wizard-close"
              aria-label={created ? t('Close') : t('Cancel')}
              disabled={!!busy}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
          <ol className="wizard-steps" aria-label={t('Steps')}>
            {steps.map(([label, hint], i) => {
              const n = i + 1;
              // Before the project exists, name and recording can be revisited; after, lyrics and notes.
              const reachable = n !== step && !working && (created ? n >= 3 : n < step);
              return (
                <li key={n} className={n === step ? 'current' : n < step ? 'done' : ''}>
                  <button
                    disabled={!reachable}
                    aria-current={n === step ? 'step' : undefined}
                    onClick={() => {
                      if (step === 3) keepLyrics();
                      setStep(n);
                    }}
                  >
                    <span className="wizard-dot">{n < step ? <Check size={13} /> : n}</span>
                    <span className="wizard-step-text">
                      <strong>{label}</strong>
                      <small>{hint}</small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </header>

        <div className="wizard-body">
          {step === 1 && (
            <>
              <h3>{t('What should the project be called?')}</h3>
              <p className="wizard-lead">
                {t('Usually the song title. It shows in the project list and in setlists.')}
              </p>
              <label className="wizard-field">
                {t('Project name')}
                <input
                  autoFocus
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && canNext) next();
                  }}
                />
              </label>
              {mobileApp ? (
                <p className="wizard-hint">{t('Projects are kept in the app storage on this device.')}</p>
              ) : (
                <label className="wizard-field">
                  {t('Parent folder')}
                  <span className="project-path-control">
                    <input value={parent} onChange={(e) => setParent(e.target.value)} />
                    <button
                      type="button"
                      className="button subtle"
                      disabled={!isTauri()}
                      onClick={async () => {
                        try {
                          const path = await open({
                            multiple: false,
                            directory: true,
                            defaultPath: parent || undefined,
                          });
                          if (typeof path === 'string') setParent(path);
                        } catch (e) {
                          setLocalError(String(e));
                        }
                      }}
                    >
                      {t('Choose folder')}
                    </button>
                  </span>
                </label>
              )}
            </>
          )}

          {step === 2 && (
            <>
              <h3>{t('Which recording do you want to practise?')}</h3>
              <p className="wizard-lead">
                {inherit
                  ? t('The recording open in the studio, with its loops, lyrics and notes.')
                  : t('Audio or video. The file is copied into the project; the original stays unchanged.')}
              </p>
              {!inherit && (
                <div className="wizard-sources">
                  <button className="wizard-source" disabled={working} onClick={() => void chooseMedia()}>
                    <FileAudio size={22} />
                    <strong>{staging ? t('Preparing the recording …') : t('Choose file')}</strong>
                  </button>
                  {isTauri() && (
                    <button
                      className="wizard-source"
                      disabled={working}
                      title={t('Choose a video or song from your Jellyfin server')}
                      onClick={() => setJellyfinOpen(true)}
                    >
                      <Server size={22} />
                      <strong>{t('From Jellyfin')}</strong>
                    </button>
                  )}
                </div>
              )}
              {source ? (
                <div className="wizard-chosen">
                  {jellyfin ? <Server size={20} /> : <FileAudio size={20} />}
                  <span>
                    <strong title={source}>{fileLabel}</strong>
                    <small>
                      {jellyfin
                        ? t('From Jellyfin · copied into the project')
                        : inherit
                          ? t('Current recording')
                          : t('Copied into the project')}
                    </small>
                  </span>
                </div>
              ) : (
                <p className="wizard-hint">{t('No recording chosen yet')}</p>
              )}
              {busy && (
                <p className="wizard-progress" role="status">
                  {busy}
                </p>
              )}
            </>
          )}

          {step === 3 && (
            <>
              <h3>
                {t('Add lyrics')} <small>{t('optional')}</small>
              </h3>
              <p className="wizard-lead">
                {t(
                  'Paste the text, load a file or search LRCLIB. Without time markers, LoopStudio can set them.',
                )}
              </p>
              <textarea
                className="wizard-lyrics"
                aria-label={t('Lyrics')}
                spellCheck={false}
                maxLength={MAX_LYRICS_LENGTH}
                value={draft}
                placeholder={t(
                  'Paste the lyrics here, one sung line per row. Plain text or LRC with time markers.',
                )}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setLyricsNotice('');
                }}
              />
              <div className="wizard-row">
                <button className="button subtle small" onClick={() => lyricsInput.current?.click()}>
                  <FileText size={14} /> {t('Load text, LRC or UltraStar file')}
                </button>
                <button className="button subtle small" disabled={lrclib} onClick={() => setLrclib(true)}>
                  <Search size={14} /> {t('Search LRCLIB')}
                </button>
                <span className="wizard-hint">
                  {summary.lines
                    ? summary.synced
                      ? t('{synced} of {lines} lines synced', {
                          synced: summary.synced,
                          lines: summary.lines,
                        })
                      : t('{count} lines', { count: summary.lines })
                    : ''}
                </span>
              </div>
              {lrclib && (
                <LrclibSearch
                  recordingName={recordingName}
                  recordingLength={recordingLength}
                  onClose={() => setLrclib(false)}
                  onTake={(text, hit) => {
                    if (draft.trim() && !window.confirm(t('Replace the current lyrics?'))) return;
                    setDraft(text.slice(0, MAX_LYRICS_LENGTH));
                    setLrclib(false);
                    setLyricsNotice(
                      hit.kind !== 'synced'
                        ? t('Lyrics taken over without markers.')
                        : hit.fits
                          ? t('Lyrics with markers taken over from LRCLIB.')
                          : t(
                              'Lyrics taken over. This version has a different length, so the markers may be off; check them or sync automatically.',
                            ),
                    );
                  }}
                />
              )}
              {lyricsNotice && <small className="wizard-hint">{lyricsNotice}</small>}
              {offerSync ? (
                <label className="wizard-check">
                  <input
                    type="checkbox"
                    checked={lyricsSync}
                    onChange={(e) => setLyricsSync(e.target.checked)}
                  />
                  <span>
                    <strong>{t('Then sync automatically')}</strong>
                    <small>
                      {t(
                        'The first time, a speech model is downloaded (356 MB, licence CC BY-NC 4.0, non-commercial use only). The sync runs on the Lyrics page.',
                      )}
                    </small>
                  </span>
                </label>
              ) : (
                summary.synced > 0 && (
                  <p className="wizard-hint">{t('The lyrics already have time markers; no sync needed.')}</p>
                )
              )}
            </>
          )}

          {step === 4 && (
            <>
              <h3>
                {t('Add notes')} <small>{t('optional')}</small>
              </h3>
              <p className="wizard-lead">
                {t('Notes belong to the whole song. You can change them on the Notes page at any time.')}
              </p>
              <div className="wizard-options" role="radiogroup" aria-label={t('Notes')}>
                {scoreOptions.map(([id, title, text, tag]) => (
                  <button
                    key={id}
                    role="radio"
                    aria-checked={score === id}
                    className={score === id ? 'wizard-option selected' : 'wizard-option'}
                    onClick={() => setScore(id)}
                  >
                    <span className="wizard-radio" aria-hidden="true" />
                    <span className="wizard-option-text">
                      <strong>{title}</strong>
                      <small>{text}</small>
                    </span>
                    {tag && <small className="wizard-tag">{tag}</small>}
                  </button>
                ))}
              </div>
              {score === 'file' && (
                <div className="wizard-row wizard-score-file">
                  <button
                    className="button subtle small"
                    disabled={scoreFile?.state === 'loading'}
                    onClick={() => scoreInput.current?.click()}
                  >
                    <FileMusic size={14} /> {scoreFile ? t('Choose another file') : t('Choose score file')}
                  </button>
                  {scoreFile && (
                    <span className={scoreFile.state === 'failed' ? 'wizard-error' : 'wizard-hint'}>
                      {scoreFile.name} ·{' '}
                      {scoreFile.state === 'loading'
                        ? t('Loading the score file …')
                        : scoreFile.state === 'ready'
                          ? t('loaded')
                          : t('The score file could not be read.')}
                    </span>
                  )}
                </div>
              )}
            </>
          )}

          {(error || localError) && (
            <p className="wizard-error" role="alert">
              {error || localError}
            </p>
          )}
        </div>

        <footer className="wizard-foot">
          {step === 2 && (
            <button className="button subtle" disabled={working} onClick={() => setStep(1)}>
              {t('Back')}
            </button>
          )}
          {step === 4 && (
            <button className="button subtle" onClick={() => setStep(3)}>
              {t('Back')}
            </button>
          )}
          <span className="wizard-note">
            {step === 2
              ? t('The project is created with this step.')
              : step === 3
                ? t('Project created. Lyrics can also be added later.')
                : step === 4
                  ? practiceNext
                    ? t('Then the practice view opens.')
                    : t('The editor opens where it runs, then you go on to the practice view.')
                  : ''}
          </span>
          {created && (
            <button className="button subtle" onClick={skip}>
              {t('Skip')}
            </button>
          )}
          <button className="button light" disabled={!canNext} onClick={next}>
            {nextLabel}
          </button>
        </footer>
      </section>
      {mobileApp && (
        <input
          ref={mediaInput}
          type="file"
          hidden
          accept={fileAccept('audio/*,video/*')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void stagePhoneFile(file);
          }}
        />
      )}
      <input
        ref={lyricsInput}
        type="file"
        hidden
        accept={fileAccept('.lrc,.txt,text/plain')}
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          if (draft.trim() && !window.confirm(t('Replace the current lyrics?'))) return;
          try {
            const read = await readLyricsFile(file);
            setDraft(read.text);
            setLyricsNotice(read.notice);
          } catch (e) {
            setLyricsNotice(e instanceof Error ? e.message : String(e));
          }
        }}
      />
      <input
        ref={scoreInput}
        type="file"
        hidden
        accept={fileAccept('.mid,.midi,.gp3,.gp4,.gp5,.gpx,.gp')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void chooseScore(file);
        }}
      />
      {jellyfinOpen && (
        <JellyfinDialog
          title={t('Recording from Jellyfin')}
          onOpen={pickJellyfin}
          onClose={() => setJellyfinOpen(false)}
        />
      )}
    </div>
  );
}
