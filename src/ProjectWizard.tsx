import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Check,
  CircleCheck,
  FileAudio,
  FileMusic,
  FileText,
  LoaderCircle,
  Monitor,
  Search,
  Server,
  X,
} from 'lucide-react';
import type { NewProject } from './projects';
import { mediaFileName } from './projects';
import type { CreateFrom } from './ProjectHome';
import type { NewRecording } from './ReplaceRecording';
import { JellyfinDialog, type JellyfinFetched } from './JellyfinDialog';
import { LrclibSearch } from './LrclibSearch';
import { MAX_LYRICS_LENGTH, parseLyrics, summarizeLyrics } from './lyrics';
import { readLyricsFile } from './lyricsFile';
import { stageMedia } from './stageMedia';
import { DropZone } from './DropZone';
import { MEDIA_EXTENSIONS, SCORE_EXTENSIONS } from './mediaTypes';
import { canDropFiles } from './fileDrag';
import { fileAccept, mobileApp } from './platform';
import { t } from './i18n';
import { HomePairForm, type LinkInfo } from './HomeServicePanel';
import type { WizardWork } from './wizardWork';
import { mediaTimeAt, type ScoreBar, type ScoreSync } from './scoreSync';

/** Why the wizard opened: a fresh project, a recording to turn into one, or the current session. */
export type WizardOpen = {
  id: number;
  from?: CreateFrom;
  /** The recording open in the studio without a project, taken over with everything set on it. */
  current?: { path: string; name: string };
  /** Starts with the choice from Jellyfin. */
  jellyfin?: boolean;
};

export type WizardFinish = { lyricsSync: boolean };
/** The loaded score, for the bar strip after the sync. */
export type WizardScore = { bars: ScoreBar[]; duration: number };

type Props = {
  start: WizardOpen;
  /** Progress of creating the project, or empty. */
  busy: string;
  error: string;
  /** Creates the project and opens it in the studio; false when that failed. */
  onCreate: (input: NewProject) => Promise<boolean>;
  /** Gives the created project another recording; false when that failed. */
  onReplace: (recording: NewRecording) => Promise<boolean>;
  /** The lyrics of the open project (after creating it). */
  lyrics: string;
  onLyrics: (lyrics: string) => void;
  recordingName: string;
  recordingLength: number;
  /** The automatic lyrics and score sync need the desktop or mobile app. */
  canAutoSync: boolean;
  /** Separating the whole song is possible (songs up to 10 minutes). */
  canSeparate: boolean;
  /** The last step, run by the studio so it goes on when the wizard closes. */
  work: WizardWork;
  /** Separates the tracks (or not) and then syncs the loaded score. */
  onWork: (withTracks: boolean) => void;
  /** Stops separating, or gives up after a failure, and syncs with the whole recording. */
  onWithoutTracks: () => void;
  score: WizardScore | null;
  /** Loads a Guitar Pro or MIDI file into the project; false when it could not be read. */
  onScoreFile: (file: File) => Promise<boolean>;
  onFinish: (choice: WizardFinish) => void;
  onClose: () => void;
};

const withoutExtension = (name: string) => name.replace(/\.[^.]+$/, '');
/** The six tracks of the separation, as the mixer names them. */
const STEM_NAMES = ['Vocals', 'Guitar', 'Bass', 'Drums', 'Piano', 'Other instruments'];

/**
 * Creating a project step by step: name, recording (the project is created here), lyrics and
 * notes. The recording can still be changed after that. Lyrics and notes can be skipped; the editor opens on the page that has work left.
 */
export function ProjectWizard({
  start,
  busy,
  error,
  onCreate,
  onReplace,
  lyrics,
  onLyrics,
  recordingName,
  recordingLength,
  canAutoSync,
  canSeparate,
  work,
  onWork,
  onWithoutTracks,
  score,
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
  const [jellyfinOpen, setJellyfinOpen] = useState(!!start.jellyfin);
  /** A recording copied into app storage (phones): the file name for the project. */
  const [localFile, setLocalFile] = useState<string | null>(
    from?.fileName ? mediaFileName(from.fileName, from.fileName) : null,
  );
  const [sessionKey, setSessionKey] = useState(from?.sessionKey);
  /** The recording in the project once that is created; `source` is then a new choice, or empty. */
  const [saved, setSaved] = useState<{ name: string; jellyfin: boolean } | null>(null);
  const [changed, setChanged] = useState(false);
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

  const [scoreFile, setScoreFile] = useState<{ name: string; state: 'loading' | 'ready' | 'failed' } | null>(
    null,
  );
  const scoreInput = useRef<HTMLInputElement>(null);
  /** Step 5: can the tracks be separated here (desktop), or which PC does it (tablets, phones)? */
  const [helper, setHelper] = useState<{ ready: boolean; pc: string | null } | null>(null);
  const [pairing, setPairing] = useState(false);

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
  const created = !!saved;
  useEffect(() => {
    if (step !== 5 || !isTauri()) return;
    let active = true;
    const check = mobileApp
      ? invoke<LinkInfo | null>('home_link_status').then((link) => ({
          ready: !!link,
          pc: link?.name ?? null,
        }))
      : invoke<boolean>('analysis_ready').then((ready) => ({ ready, pc: null }));
    void check
      .then((value) => {
        if (active) setHelper(value);
      })
      .catch(() => {
        if (active) setHelper({ ready: false, pc: null });
      });
    return () => {
      active = false;
    };
  }, [step]);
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
  /** A recording on this computer, chosen in the dialog or dropped. */
  function takeMedia(path: string) {
    setLocalError('');
    setSource(path);
    setSessionKey(undefined);
    setJellyfin(null);
    setLocalFile(null);
    takeName(withoutExtension(path.split(/[\\/]/).pop()!));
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
      if (typeof path === 'string') takeMedia(path);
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
      setSaved({ name: fileLabel, jellyfin: !!jellyfin });
      dropChoice();
      setStep(3);
    }
  }
  /** Forgets a recording that was chosen but not taken into the project. */
  function dropChoice() {
    setSource('');
    setJellyfin(null);
    setLocalFile(null);
    setSessionKey(undefined);
    setLocalError('');
  }
  /** Another recording for the project that exists already; lyrics and notes stay. */
  async function replace() {
    setLocalError('');
    const mediaName = jellyfin ? mediaFileName(jellyfin.name, jellyfin.path) : (localFile ?? undefined);
    if (await onReplace({ source, name: fileLabel, mediaName, jellyfinKey: jellyfin?.key })) {
      setSaved({ name: fileLabel, jellyfin: !!jellyfin });
      setChanged(true);
      dropChoice();
      setStep(3);
    }
  }
  /** Moves between the steps; what is entered in the step left behind is kept. */
  function goTo(n: number) {
    if (step === 3) keepLyrics();
    if (created && step === 2) dropChoice();
    setStep(n);
  }
  /** Lyrics entered here replace the project's; an empty field leaves them as they are. */
  function keepLyrics() {
    if (draft.trim() && draft !== lyrics) onLyrics(draft.slice(0, MAX_LYRICS_LENGTH));
  }
  async function loadLyrics(file: File) {
    if (draft.trim() && !window.confirm(t('Replace the current lyrics?'))) return;
    try {
      const read = await readLyricsFile(file);
      setDraft(read.text);
      setLyricsNotice(read.notice);
    } catch (e) {
      setLyricsNotice(e instanceof Error ? e.message : String(e));
    }
  }
  async function chooseScore(file: File) {
    setScoreFile({ name: file.name, state: 'loading' });
    const ok = await onScoreFile(file);
    setScoreFile({ name: file.name, state: ok ? 'ready' : 'failed' });
  }
  const offerSync = canAutoSync && summary.lines > 0 && !summary.synced;
  const wantLyricsSync = offerSync && lyricsSync;
  const scoreLoaded = scoreFile?.state === 'ready';
  /** A loaded score is synced in step 5, after the tracks (or without them). */
  const syncScore = scoreLoaded && canAutoSync;
  function finish() {
    onFinish({ lyricsSync: wantLyricsSync });
  }
  const phase = work.phase;
  const running = phase === 'separating' || phase === 'syncing';
  const canStartTracks = canSeparate && !!helper?.ready;
  const finishLabel = wantLyricsSync ? t('Finish: sync the lyrics') : t('Finish: start practising');
  const working = !!busy || staging || (step === 5 && running);
  const fileLabel =
    start.current?.name ?? jellyfin?.name ?? localFile ?? (source ? source.split(/[\\/]/).pop()! : '');
  const steps = [
    [t('Name'), t('Project')],
    [t('Recording'), t('Audio or video')],
    [t('Lyrics'), t('optional')],
    [t('Notes'), t('optional')],
    [t('Instruments'), t('optional')],
  ];
  const canNext =
    step === 1
      ? !!name.trim() && (!isTauri() || !!parent.trim())
      : step === 2
        ? (!!source || created) && !working && scoreFile?.state !== 'loading' && isTauri()
        : step === 4
          ? scoreLoaded
          : step === 5
            ? phase === 'idle'
              ? canStartTracks
              : phase === 'failed' || phase === 'done' || mobileApp
            : true;
  const next = () => {
    if (step === 1) setStep(2);
    else if (step === 2) {
      if (!created) void create();
      else if (source) void replace();
      else setStep(3);
    } else if (step === 3) {
      keepLyrics();
      setStep(4);
    } else if (step === 4) setStep(5);
    else if (phase === 'idle' || phase === 'failed') onWork(true);
    // On tablets and phones the PC may take a while: practising can start, the rest goes on.
    else finish();
  };
  const skip = () => {
    if (step === 3) setStep(4);
    else if (step === 4) setStep(5);
    else if (phase === 'separating' || phase === 'failed') onWithoutTracks();
    else if (syncScore) onWork(false);
    else finish();
  };
  const showSkip =
    step >= 3 && (step !== 5 || phase === 'idle' || phase === 'separating' || phase === 'failed');
  const skipLabel =
    step === 5 && (phase === 'separating' || phase === 'failed') ? t('Continue without tracks') : t('Skip');
  const nextLabel =
    step === 2
      ? !created
        ? t('Create project')
        : source
          ? t('Change recording')
          : t('Next')
      : step === 5
        ? phase === 'idle'
          ? mobileApp
            ? syncScore
              ? t('Send to the PC and sync')
              : t('Send to the PC')
            : syncScore
              ? t('Separate tracks and sync')
              : t('Separate tracks')
          : phase === 'failed'
            ? t('Try again')
            : running && !mobileApp
              ? t('Working …')
              : finishLabel
        : t('Next');
  const note =
    step === 2
      ? !created
        ? t('The project is created with this step.')
        : source && work.separated
          ? t('The new file replaces the one in the project. The separated tracks go with it.')
          : source
            ? t('The new file replaces the one in the project.')
            : ''
      : step === 3
        ? changed && saved
          ? t('Recording changed: {name}', { name: saved.name })
          : t('Project created. Lyrics can also be added later.')
        : step === 4
          ? scoreLoaded
            ? ''
            : t('Without a score file: Skip.')
          : step === 5
            ? running
              ? mobileApp
                ? t('You can start practising already; the rest goes on in the background.')
                : t('This takes a few minutes.')
              : phase === 'done'
                ? wantLyricsSync
                  ? t('Then the Lyrics page opens.')
                  : t('Then the practice view opens.')
                : ''
            : '';

  return (
    <div className="modal-backdrop wizard-backdrop">
      <section className="wizard" role="dialog" aria-modal="true" aria-label={t('New project')}>
        <header className="wizard-head">
          <div className="wizard-title">
            <h2>{inherit ? t('Take over the current practice session') : t('New project')}</h2>
            <span className="wizard-count">{t('Step {n} of 5', { n: step })}</span>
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
              // The name is settled once the project exists. Its recording can still be changed,
              // except in a session taken over with the loops set on it.
              const reachable = n !== step && !working && (created ? n >= (inherit ? 3 : 2) : n < step);
              return (
                <li key={n} className={n === step ? 'current' : n < step ? 'done' : ''}>
                  <button
                    disabled={!reachable}
                    aria-current={n === step ? 'step' : undefined}
                    onClick={() => goTo(n)}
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
                  : created
                    ? t('Wrong file? Just choose another one. Lyrics and notes stay.')
                    : t('Audio or video. The file is copied into the project; the original stays unchanged.')}
              </p>
              {!inherit && canDropFiles && (
                <>
                  <DropZone
                    big
                    accept={MEDIA_EXTENSIONS}
                    hint={t('Audio or video, for example .mp3, .wav or .mp4')}
                    multiple={false}
                    disabled={working}
                    onPaths={([file]) => takeMedia(file.path)}
                  >
                    <button className="button light" disabled={working} onClick={() => void chooseMedia()}>
                      <FileAudio size={17} /> {t('Choose file')}
                    </button>
                  </DropZone>
                  <div className="wizard-row">
                    <button
                      className="button subtle"
                      disabled={working}
                      title={t('Choose a video or song from your Jellyfin server')}
                      onClick={() => setJellyfinOpen(true)}
                    >
                      <Server size={15} /> {t('From Jellyfin')}
                    </button>
                  </div>
                </>
              )}
              {!inherit && !canDropFiles && (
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
              {!source && saved ? (
                <div className="wizard-chosen">
                  {saved.jellyfin ? <Server size={20} /> : <FileAudio size={20} />}
                  <span>
                    <strong>{saved.name}</strong>
                    <small>{t('In the project')}</small>
                  </span>
                </div>
              ) : source ? (
                <div className="wizard-chosen">
                  {jellyfin ? <Server size={20} /> : <FileAudio size={20} />}
                  <span>
                    <strong title={source}>{fileLabel}</strong>
                    <small>
                      {saved
                        ? t('Replaces “{name}”', { name: saved.name })
                        : jellyfin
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
              <DropZone accept={['lrc', 'txt']} multiple={false} onFiles={([file]) => void loadLyrics(file)}>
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
              </DropZone>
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
                {canAutoSync
                  ? t(
                      'Guitar Pro or MIDI. It is synced after working out the instruments; with separated tracks that is most precise.',
                    )
                  : t('Guitar Pro or MIDI. Sync it with the recording on the Notes page.')}
              </p>
              {scoreFile && scoreFile.state !== 'failed' ? (
                <div className="wizard-file">
                  <span className={`wizard-file-icon ${scoreFile.state}`} aria-hidden="true">
                    {scoreFile.state === 'loading' ? (
                      <LoaderCircle size={18} className="spinner" />
                    ) : (
                      <Check size={18} />
                    )}
                  </span>
                  <span className="wizard-file-text">
                    <strong>{scoreFile.name}</strong>
                    <small>
                      {scoreFile.state === 'loading' ? t('Loading the score file …') : t('loaded')}
                    </small>
                  </span>
                  <button
                    className="button subtle"
                    disabled={scoreFile.state === 'loading'}
                    onClick={() => scoreInput.current?.click()}
                  >
                    {t('Choose another file')}
                  </button>
                </div>
              ) : canDropFiles ? (
                <DropZone
                  big
                  accept={SCORE_EXTENSIONS}
                  multiple={false}
                  onFiles={([file]) => void chooseScore(file)}
                >
                  <button className="button light" onClick={() => scoreInput.current?.click()}>
                    <FileMusic size={17} /> {t('Choose score file')}
                  </button>
                </DropZone>
              ) : (
                <button className="wizard-drop" onClick={() => scoreInput.current?.click()}>
                  <FileMusic size={34} aria-hidden="true" />
                  <strong>{t('Choose score file')}</strong>
                  <small>.gp · .gp5 · .gpx · .mid</small>
                </button>
              )}
              {scoreFile?.state === 'failed' && (
                <p className="wizard-error">
                  {scoreFile.name} · {t('The score file could not be read.')}
                </p>
              )}
              <p className="wizard-hint">
                {t('No score file? Just skip. In the next step LoopStudio can work out the instruments.')}
              </p>
            </>
          )}

          {step === 5 && (
            <>
              <h3>
                {t('Work out the instruments')} <small>{t('optional')}</small>
              </h3>
              <p className="wizard-lead">
                {t(
                  'Separates the whole song into tracks for the mixer, so that while practising you can turn single instruments down or listen to them alone.',
                )}
              </p>
              <div className="wizard-stems" aria-hidden="true">
                {STEM_NAMES.map((stem) => (
                  <span key={stem}>{t(stem)}</span>
                ))}
              </div>
              {phase === 'idle' && (
                <>
                  {!canSeparate ? (
                    <p className="wizard-hint">
                      {t('Tracks can be separated for songs of up to 10 minutes.')}
                    </p>
                  ) : mobileApp ? (
                    helper &&
                    (helper.ready ? (
                      <div className="wizard-pc">
                        <Monitor size={22} aria-hidden="true" />
                        <span>
                          <strong>{helper.pc}</strong>
                          <small>{t('connected')}</small>
                        </span>
                      </div>
                    ) : (
                      <div className="wizard-pc-card web-access">
                        <strong>{t('No PC connected yet')}</strong>
                        {pairing ? (
                          <HomePairForm
                            onPaired={(link) => {
                              setPairing(false);
                              setHelper({ ready: true, pc: link.name });
                            }}
                          />
                        ) : (
                          <>
                            <small>
                              {t(
                                'The tracks are separated by LoopStudio on your PC. Connect this device with it once.',
                              )}
                            </small>
                            <button className="button light" onClick={() => setPairing(true)}>
                              {t('Connect to PC')}
                            </button>
                          </>
                        )}
                      </div>
                    ))
                  ) : (
                    helper &&
                    !helper.ready && (
                      <p className="wizard-hint">{t('The local analysis environment is not ready yet.')}</p>
                    )
                  )}
                  {canStartTracks && mobileApp && (
                    <p className="wizard-hint">
                      {t(
                        'You can close the app meanwhile. If the PC is off, the job waits until it can be reached.',
                      )}
                    </p>
                  )}
                  {syncScore && (
                    <p className="wizard-hint">
                      {t(
                        'Then your score file is synced with the separated tracks. If you skip, it is synced with the whole recording, which is less precise.',
                      )}
                    </p>
                  )}
                </>
              )}
              {running && <WorkSteps work={work} remote={mobileApp} withSync={syncScore} />}
              {phase === 'failed' && (
                <div className="wizard-failed" role="alert">
                  <strong>{t('Separating the tracks failed')}</strong>
                  <span>{work.error}</span>
                  <small>
                    {syncScore
                      ? t(
                          'Try again, or continue without tracks: the notes are then synced with the whole recording.',
                        )
                      : t('Try again, or continue without tracks.')}
                  </small>
                </div>
              )}
              {phase === 'done' && (
                <>
                  {work.separated && (
                    <p className="wizard-done">
                      <CircleCheck size={18} aria-hidden="true" />{' '}
                      {t('Six tracks separated, ready in the mixer.')}
                    </p>
                  )}
                  {work.sync && score && (
                    <SyncStrip sync={work.sync} score={score} songDuration={recordingLength} />
                  )}
                  {work.syncError && <p className="wizard-error">{work.syncError}</p>}
                </>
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
          {step === 2 && !created && (
            <button className="button subtle" disabled={working} onClick={() => setStep(1)}>
              {t('Back')}
            </button>
          )}
          {((step === 3 && !inherit) ||
            step === 4 ||
            (step === 5 && (phase === 'idle' || phase === 'failed'))) && (
            <button className="button subtle" onClick={() => goTo(step - 1)}>
              {t('Back')}
            </button>
          )}
          <span className="wizard-note">{note}</span>
          {showSkip && (
            <button className="button subtle" onClick={skip}>
              {skipLabel}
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
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void loadLyrics(file);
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

/** What runs in step 5: on tablets and phones the stages of the job on the PC, then the sync here. */
function WorkSteps({ work, remote, withSync }: { work: WizardWork; remote: boolean; withSync: boolean }) {
  const separating = work.phase === 'separating';
  const stage = work.progress.stage;
  const tasks = [
    ...(work.separate
      ? remote
        ? [
            t('Send the recording to the PC'),
            t('Waiting on the PC'),
            t('The PC separates the tracks'),
            t('Fetch the tracks'),
          ]
        : [t('Separate the tracks')]
      : []),
    ...(withSync
      ? [work.separate ? t('Sync the notes with the tracks') : t('Sync the notes with the recording')]
      : []),
  ];
  const separateCount = work.separate ? (remote ? 4 : 1) : 0;
  const current = !separating
    ? separateCount
    : remote
      ? Math.max(
          0,
          ['upload', 'queue', 'run', 'fetch'].indexOf(stage === 'wait' || !stage ? 'upload' : stage),
        )
      : 0;
  return (
    <div className="wizard-work" role="status">
      <ol>
        {tasks.map((label, i) => {
          const state = i < current ? 'done' : i === current ? 'current' : '';
          return (
            <li key={label} className={state}>
              <span className="wizard-work-dot" aria-hidden="true">
                {i < current ? <Check size={13} /> : i + 1}
              </span>
              <span className="wizard-work-label">{label}</span>
              {i === current && separating && !remote && (
                <span className="wizard-work-meta">{Math.round(work.progress.percent)} %</span>
              )}
              {i === current && (!separating || remote) && (
                <LoaderCircle size={15} className="spinner wizard-work-meta" aria-hidden="true" />
              )}
            </li>
          );
        })}
      </ol>
      {work.progress.message && <small>{work.progress.message}</small>}
    </div>
  );
}

/** The result of the sync: one strip with a mark per bar, like on the Notes page. */
function SyncStrip({
  sync,
  score,
  songDuration,
}: {
  sync: ScoreSync;
  score: WizardScore;
  songDuration: number;
}) {
  const checks = new Set((sync.auto?.check ?? []).map((c) => Math.round(c.score * 1000)));
  const bars = score.bars;
  const marked = bars.filter((bar) => checks.has(Math.round(bar.time * 1000))).length;
  const notesEnd = mediaTimeAt(sync, score.duration);
  const firstMedia = bars.length ? mediaTimeAt(sync, bars[0].time) : 0;
  const barLength = bars.length > 1 ? (notesEnd - firstMedia) / bars.length : 2;
  const tail = songDuration > notesEnd + 1 ? songDuration - notesEnd : 0;
  const stems = sync.auto?.stems.length ?? 0;
  return (
    <div className="autosync wizard-sync">
      <div className="wizard-sync-head">
        <strong>{t('{count} bars placed', { count: sync.anchors.length })}</strong>
        <small>
          {stems ? t('Compared with the separated tracks') : t('Compared with the whole recording')}
        </small>
      </div>
      <div
        className="autosync-strip wizard-strip"
        role="img"
        aria-label={t('{sure} bars sure, {check} to check', { sure: bars.length - marked, check: marked })}
      >
        {bars.map((bar, index) => (
          <span
            key={index}
            className={`autosync-bar ${checks.has(Math.round(bar.time * 1000)) ? 'check' : 'sure'}`}
          />
        ))}
        {tail > 0 && (
          <span className="autosync-bar gap" style={{ flexGrow: tail / Math.max(0.5, barLength) }} />
        )}
      </div>
      <div className="autosync-legend">
        <span>
          <i className="sure" />
          {t('sure')}
        </span>
        <span>
          <i className="check" />
          {t('please check')}
        </span>
        {tail > 0 && (
          <span>
            <i className="gap" />
            {t('no counterpart')}
          </span>
        )}
      </div>
      <small className="wizard-hint">
        {marked
          ? t('{count} bars to check. You can do that later on the Notes page: tap a bar, listen, move it.', {
              count: marked,
            })
          : t('All bars were placed with confidence.')}
      </small>
    </div>
  );
}
