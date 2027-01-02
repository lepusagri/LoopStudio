import { Fold } from './Fold';
import { LoopShift } from './LoopShift';
import { DetectedNotesReview } from './DetectedNotesReview';
import { emptyScoreDocument } from './emptyScore';
import {
  defaultSongTempo,
  effectiveRhythm,
  moveRange,
  normalizeSongTempo,
  snapRange,
  validBpm,
  type SongTempo,
} from './tempo';
import type { Range } from './timelineRange';
import { scoreTrackForStem, stemForScoreTrack } from './analysisTrack';
import { alignmentForPractice, mappedTime, supersededAlignment, validAlignment } from './scoreTransport';
import { mediaTimeAt, scoreTimeAt, type ScoreSync } from './scoreSync';
import { SoloSectionsPanel } from './SoloSectionsPanel';
import { sectionName, sectionTimes, type SoloSetup } from './soloSections';
import { loopForScore, analysisForRange } from './loopResize';
import { LoopTabTool } from './LoopTabTool';
import {
  LoopChips,
  PhoneDock,
  PhoneHeader,
  PhoneLoopList,
  PhoneMenu,
  PhoneMiniBar,
  TempoPresets,
  usePhoneLayout,
} from './PhoneUi';
import { practiceSummary } from './loopPractice';
import { LoopList, LoopPicker } from './LoopList';
import { loopScoreFit, replaceScoreTrack, type TabDraft } from './loopTabs';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ensureGp7, reconcileScoreState } from './gp7Document';
import { flushOpenEditor, hasOpenEditor } from './editorSession';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Gamepad2,
  Guitar,
  ChevronFirst,
  Headphones,
  Pause,
  Circle,
  Play,
  Plus,
  Repeat2,
  Save,
  Server,
  MicVocal,
  ScrollText,
  Pencil,
  FolderOpen,
  Music,
  SlidersHorizontal,
  Wrench,
  Settings,
  Users,
  Volume2,
  X,
  Link2,
  Lock,
  LockOpen,
  Globe,
  Monitor,
  RadioTower,
} from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { closeAfterSaving } from './windowClose';
import { ProjectHome, type CreateFrom } from './ProjectHome';
import { UnlockQuestion } from './LockProject';
import { ProjectWizard, type WizardFinish, type WizardOpen } from './ProjectWizard';
import { useWizardWork } from './wizardWork';
import { clearStarts, requestStart } from './wizardStart';
import { createProjectSaver } from './projectSaver';
import { restoreMaterial, type RestoredMaterial } from './materialRestore';
import { songMaterialFrom } from './songMaterial';
import {
  listProjects,
  forgetProjects,
  deleteProject,
  openProject,
  createProject,
  replaceRecording,
  restoreRecording,
  lockProject,
  emptyWorkspace,
  type OpenProject,
  type RecentProject,
  type NewProject,
  mediaFileName,
} from './projects';
import {
  demoNotes,
  formatTime,
  parseMidi,
  peaksFrom,
  synthWav,
  validLoop,
  type Loop,
  type LoopRhythm,
  type Note,
  type NoteTrack,
  type Session,
} from './music';
import { loadSessions, saveSessions } from './storage';
import { parseGuitarPro } from './guitarPro';
import { AnalysisPanel, streamDescription, type StreamDescription } from './AnalysisPanel';
import {
  hasDetectedNotes,
  isSongStems,
  notesPending,
  SEPARATE_MAX_SECONDS,
  type AnalysisResult,
  type NotesReview,
} from './analysis';
import { ScoreStudio, type ScoreDocument, type ScorePlaybackState } from './ScoreStudio';
import { AudioSettingsPanel } from './AudioSettingsPanel';
import {
  defaultAudioSettings,
  loadAudioSettings,
  playbackSettingsKey,
  saveAudioSettings,
  type AudioSettings,
} from './nativeAudio';
import { closeLeftEngine, NativeEngine } from './nativeEngine';
import { GamesView } from './GamesView';
import { currentPassage, firstPassage, gamePassages, wholeSong, type GamePassage } from './games';
import type { Song } from './earBand';
import type { EngineProblem } from './EarSoundSettings';
import { loadGameKind, saveGameKind, type GameKind } from './earPrefs';
import { useTakes } from './takes';
import { TakeBar } from './TakeBar';
import { TakeMixer } from './TakeMixer';
import { JamMixer } from './JamMixer';
import { JamBar } from './JamBar';
import { useJamSession } from './jam';
import { chordsOfScore } from './chords';
import { scoreBars } from './ScoreSongSync';
import {
  findCachedAnalysis,
  loadMaterial,
  saveMaterial,
  restoreScore,
  samePassage,
  serializeScore,
} from './loopMaterials';
import { TabTools } from './TabTools';
import { Sidebar, type Area, type EditorSectionItem } from './Sidebar';
import { EmptyStageIllustration } from './BrandLogo';
import { PracticeControls, stepSpeed } from './PracticeControls';
import { countInPlan, defaultCountIn, playCountIn, type CountInSettings } from './countIn';
import { defaultSpeedTrainer, speedAfterPass, type SpeedTrainer } from './speedTrainer';
import {
  clampCents,
  normalizeLoopPractice,
  practiceFromState,
  samePractice,
  stateFromPractice,
} from './loopPractice';
import { HelpDialog } from './HelpDialog';
import { DropOverlay, ProjectBusyOverlay } from './Overlays';
import { TempoBadge, TempoPanel } from './TempoPanel';
import { JellyfinDialog, type JellyfinFetched } from './JellyfinDialog';
import { GlobalSettingsPanel, settingsOpenAt } from './GlobalSettingsPanel';
import { SoundPage } from './SoundPage';
import {
  defaultSettings,
  loadGlobalSettings,
  saveGlobalSettings,
  type GlobalSettings,
} from './globalSettings';
import { PlaybackTime, Timeline } from './Timeline';
import { readWaveform } from './waveform';
import './style.css';
import { fileAccept, iosDevice, mobileApp, webClient } from './platform';
import { useAwakeAroundPlayback } from './keepAwake';
import { debugLog } from './debugLog';
import { fetchJellyfinCover } from './projectLooks';
import type { NewRecording } from './ReplaceRecording';
import { WebProjectHome } from './WebProjectHome';
import { WebJoin } from './WebJoin';
import { WebBandPanel } from './WebBandPanel';
import { WebAccessPanel, restoreWebAccess } from './WebAccessPanel';
import { HomeServicePanel, restoreHomeService } from './HomeServicePanel';
import {
  WEB_AUTH_EVENT,
  fileSrc,
  installWebPolyfills,
  startWebPing,
  webMasterLoop,
  webToken,
} from './webClient';
import { useMediaPlayer } from './useMediaPlayer';
import { t, useLanguage } from './i18n';
import { parseLyrics, parseMelody, summarizeLyrics, timeLyrics } from './lyrics';
import { LyricsOverlay, loadLyricsDisplay, saveLyricsDisplay, type LyricsDisplay } from './LyricsOverlay';
import { LyricsView } from './LyricsView';
import { KaraokeView } from './KaraokeView';
import { InstrumentView } from './InstrumentView';
import { SetlistBar } from './SetlistBar';
import { connectSetlists, followOpened, runningSetlist, stepSetlist, useSetlists } from './setlist';
import { openSetlistSong, useSetlistStudio } from './setlistFetch';
import { LyricsPanel } from './LyricsPanel';
import type { AlignSource } from './lyricsAlign';
import { autoSyncSource, installAutoSyncConsole, type AutoSyncContext } from './scoreAutoSync';
import { MidiSettings } from './MidiSettings';
import { MidiOutputSettings } from './MidiOutputSettings';
import { MidiIndicator, MidiTracksPanel } from './MidiTracksPanel';
import { SceneMarksPanel } from './SceneMarksPanel';
import { useSceneMarks } from './sceneMarks';
import { normalizeMidiSong, type MidiSong } from './midiSong';
import {
  loadMidiOutPrefs,
  midiOutputPossible,
  saveMidiOutPrefs,
  sendMidi,
  type MidiOutPrefs,
} from './midiOutput';
import { useMidiTracks } from './useMidiTracks';
import { BandBar } from './BandBar';
import { MasterButton } from './MasterButton';
import { ConnectPage, connectOpenAt, type ConnectId } from './ConnectPage';
import { anchorPosition, setProjectOpener, shareProject, shareSetlist, useBandSession } from './bandSession';
import { useBandTransport } from './useBandTransport';
import { TrackStemMap } from './TrackStemMap';
import { SidePanel, loadSidePanelOpen, saveSidePanelOpen } from './SidePanel';
import {
  isEditorSection,
  loadEditorSection,
  playerOnPage,
  saveEditorSection,
  type EditorSection,
} from './editorSection';
import { StemMixer } from './StemMixer';
import { SoundPanel } from './SoundPanel';
import { LoopSoundTable } from './LoopSoundTable';
import {
  audioSettingsSaved,
  normalizeLoopSound,
  useSound,
  withRole,
  withScene,
  type LoopSound,
  type Role,
} from './sound';
import { useStemMix } from './useStemMix';
import { loadMyTrack, preferredTrack } from './myTrack';
import { useExpressionPedal } from './expressionPedal';
import { useMidiInput } from './useMidiInput';
import {
  actionFor,
  bind,
  comesFrom,
  loadMidiPrefs,
  saveMidiPrefs,
  type MidiAction,
  sameTrigger,
  SOUND_ACTIONS,
  soundMessage,
  type MidiPrefs,
  type MidiTrigger,
} from './midiControl';
import { stageMedia } from './stageMedia';
import { canDropFiles, fitsEnding, readDropped, useWindowDrop, type DroppedFile } from './fileDrag';
import { MEDIA_EXTENSIONS, SCORE_EXTENSIONS } from './mediaTypes';
import { TunerPage, TuningForkIcon } from './TunerPage';

const AUTOSAVE_DELAY_MS = 600;
/** Tells one opening of the wizard from the next. */
const freshId = () => Date.now();
const ENGINE_SETTING = 'loopstudio.audioEngine';
function readEngineSetting() {
  try {
    return localStorage.getItem(ENGINE_SETTING) === 'on';
  } catch {
    return false;
  }
}
function writeEngineSetting(enabled: boolean) {
  try {
    localStorage.setItem(ENGINE_SETTING, enabled ? 'on' : 'off');
  } catch {
    // Remembering the choice is a convenience only.
  }
}

type Media = {
  key: string;
  name: string;
  url: string;
  kind: 'audio' | 'video';
  demo?: boolean;
  midiOnly?: boolean;
  nativePath?: string;
  blob?: Blob;
};
/** What can be dropped anywhere in the studio window. */
const WINDOW_ENDINGS = [...MEDIA_EXTENSIONS, ...SCORE_EXTENSIONS];
function App() {
  // Re-render everything when the interface language changes.
  useLanguage();
  const [practiceChoice, setPracticeMode] = useState(false);
  const { phone, landscape } = usePhoneLayout();
  /** The phone's menu (⋯) or its full screen choice. */
  const [phoneMenu, setPhoneMenu] = useState<'menu' | 'full' | null>(null);
  /** The phone's practice-and-mix sheet, and the tab to open it on. */
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetRequest, setSheetRequest] = useState<{ tab: 'practice' | 'mix' | 'record'; at: number } | null>(
    null,
  );
  const [webBandOpen, setWebBandOpen] = useState(false);
  const [area, setArea] = useState<Area>('projects');
  const [globalSettings, setGlobalSettings] = useState<GlobalSettings>(defaultSettings),
    [globalSettingsReady, setGlobalSettingsReady] = useState(false),
    [globalSettingsError, setGlobalSettingsError] = useState('');
  useEffect(() => {
    let alive = true;
    void loadGlobalSettings()
      .then((value) => {
        if (alive) {
          setGlobalSettings(value);
          setGlobalSettingsReady(true);
        }
      })
      .catch((e) => {
        if (alive) setGlobalSettingsError(String(e));
      });
    return () => {
      alive = false;
    };
  }, []);
  function showSettings() {
    // With USB direct the song plays on: its load shows there, and what is changed is heard.
    if (audioSettings.mode !== 'usb') player.pause();
    setDragging(false);
    setArea('settings');
  }
  /** Connect: band session, jam, PC and browsers; `id` opens that card. */
  function showConnect(id?: ConnectId) {
    if (id) connectOpenAt(id);
    setDragging(false);
    setArea('connect');
  }
  const [project, setProject] = useState<OpenProject | null>(null),
    [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [projectBusy, setProjectBusy] = useState(''),
    [projectError, setProjectError] = useState(''),
    [projectSaveState, setProjectSaveState] = useState(() => t('Saved'));
  const [saveAttempt, setSaveAttempt] = useState(0);
  /** The open new-project wizard and what it was opened with. */
  const [wizard, setWizard] = useState<WizardOpen | null>(null);
  /** After the wizard started a sync: whether the lyrics still wait for theirs. */
  const [afterWizard, setAfterWizard] = useState<{ lyrics: boolean } | null>(null);
  const projectTransition = useRef(false),
    projectLoading = useRef(false),
    /** Counts opened projects, so the band session can tell whether a followed song opened. */
    projectsApplied = useRef(0);
  const band = useBandSession();
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const projectRef = useRef(project);
  projectRef.current = project;
  /** The open project is locked: it can only be practised until it is unlocked. */
  const projectLocked = !webClient && !!project?.snapshot.locked;
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const [savingLoop, setSavingLoop] = useState(false);
  const [tabDraft, setTabDraft] = useState<TabDraft>({ clips: [] });
  const [scoreDocument, setScoreDocument] = useState<ScoreDocument | null>(null);
  const [scoreState, setScoreState] = useState<ScorePlaybackState | null>(null),
    [scoreVersion, setScoreVersion] = useState(0);
  const [selectedLoopId, setSelectedLoopId] = useState<string | null>(null),
    [restoring, setRestoring] = useState(false);
  const materialEditable = useRef(true);
  const restoreGeneration = useRef(0),
    loopsRef = useRef<Loop[]>([]);
  const mediaInput = useRef<HTMLInputElement>(null),
    midiInput = useRef<HTMLInputElement>(null);
  const fileGeneration = useRef(0),
    midiGeneration = useRef(0);
  const legacyLoaded = useRef(false);
  const store = useRef<Session[]>([]),
    saveQueue = useRef(Promise.resolve());
  const [ready, setReady] = useState(false);
  const [media, setMedia] = useState<Media | null>(null);
  // In a browser only practising is possible; preparing happens on the master.
  const practiceMode = webClient || practiceChoice || (projectLocked && area === 'studio' && !!media);
  /** Someone wants to prepare the locked project: ask whether to unlock it. */
  const [unlockAsked, setUnlockAsked] = useState(false);
  const [speed, setSpeed] = useState(1),
    [volume, setVolume] = useState(0.7);
  const [a, setA] = useState<number | null>(null),
    [b, setB] = useState<number | null>(null),
    [looping, setLooping] = useState(false);
  const [loops, setLoops] = useState<Loop[]>([]),
    [loopName, setLoopName] = useState('');
  const [notes, setNotes] = useState<Note[]>([]),
    [tracks, setTracks] = useState<NoteTrack[]>([]),
    [track, setTrack] = useState(-1);
  const [, setMidiName] = useState(''),
    [offset, setOffset] = useState(0);
  const [peaks, setPeaks] = useState<number[]>([]),
    [waveState, setWaveState] = useState('');
  const [view, setView] = useState<'guitar' | 'piano' | 'notation' | 'edit'>('notation');
  const [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false),
    [help, setHelp] = useState(false),
    [dragging, setDragging] = useState(false);
  const [sourceVersion, setSourceVersion] = useState(0);
  /** The open project just got another recording: notes and lyrics may no longer fit it. */
  const [replaced, setReplaced] = useState(false);
  // Notices close on their own after a few seconds; a new notice restarts the timer.
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 5000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const [trainer, setTrainer] = useState<SpeedTrainer>(defaultSpeedTrainer),
    [trainerPasses, setTrainerPasses] = useState(0);
  // A different passage restarts the trainer at its start tempo.
  const trainerRange = `${a}:${b}`;
  const [trainedRange, setTrainedRange] = useState(trainerRange);
  if (trainedRange !== trainerRange) {
    setTrainedRange(trainerRange);
    setTrainerPasses(0);
    if (trainer.enabled) setSpeed(trainer.start);
  }
  const [engineEnabled, setEngineEnabled] = useState(() => readEngineSetting()),
    [semitones, setSemitones] = useState(0);
  /** Fine tuning of the recording in cents; stored with the song, not with a loop. */
  const [cents, setCents] = useState(0);
  /** The project's default effect presets; loops without their own use these. */
  const [projectSound, setProjectSound] = useState<LoopSound | undefined>();
  /** MIDI tracks of the song, sent to external devices while it plays. */
  const [midiSong, setMidiSong] = useState<MidiSong | null>(null);
  const [midiOutPrefs, setMidiOutPrefs] = useState<MidiOutPrefs>(loadMidiOutPrefs);
  /** Counts up to open the Sound page in the tools. */
  /** Capo fret for the chord shapes; stored with the song. */
  const [capo, setCapo] = useState(0);
  /** Whose tuning the solo games sound in; none: the song's. */
  const [earVoice, setEarVoice] = useState<Session['earVoice']>();
  function changeEngineEnabled(enabled: boolean) {
    setEngineEnabled(enabled);
    writeEngineSetting(enabled);
  }
  // Band session: a slave plays muted unless sound on this device is switched on, and may play
  // a little faster or slower for a moment to stay with the master.
  const [bandNudge, setBandNudge] = useState(1);
  const bandSilent = band.role === 'slave' && !band.localAudio;
  // A browser without its own sound shows the master's position directly (see useMediaPlayer).
  const webFollowKey = webClient && bandSilent && band.follow?.state === 'ready' ? band.follow.key : null;
  // Native audio (system audio or ASIO): the sound goes through the Rust engine for recordings
  // that are files on this device; otherwise through the browser as before.
  const [audioSettings, setAudioSettings] = useState<AudioSettings>(defaultAudioSettings);
  useEffect(() => {
    let cancelled = false;
    loadAudioSettings()
      .then((loaded) => {
        if (!cancelled) setAudioSettings(loaded);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const changeAudioSettings = (next: AudioSettings) => {
    setAudioSettings(next);
    void saveAudioSettings(next).then(audioSettingsSaved, (e: unknown) => setMessage(String(e)));
  };
  const nativeAudio = audioSettings.mode !== 'browser' && isTauri() && !!media?.nativePath;
  /** The tuner needs a song open in the app (it listens through the native engine). */
  const tunerAvailable = isTauri() && !webClient && !!media;
  const player = useMediaPlayer({
    source: media,
    audio: media?.blob ?? media?.url ?? null,
    engineEnabled: (engineEnabled || nativeAudio) && !bandSilent,
    nativePath: nativeAudio ? media?.nativePath : null,
    nativeSettings: playbackSettingsKey(audioSettings),
    muted: bandSilent,
    rateNudge: bandNudge,
    followClock: webFollowKey ? () => anchorPosition(webFollowKey) : undefined,
    // The fine tuning of the recording comes on top of the loop's semitones.
    semitones: semitones + cents / 100,
    speed,
    volume,
    a,
    b,
    looping,
    onPlaybackError: () => setMessage(t('The file cannot be played. Try MP3, WAV or MP4 with H.264/AAC.')),
    onLoopWrap: () => {
      if (!trainer.enabled) return;
      const passes = trainerPasses + 1;
      setTrainerPasses(passes);
      setSpeed((current) => speedAfterPass(trainer, current, passes));
    },
  });
  const nativeEngine = player.engine instanceof NativeEngine ? player.engine : null;
  // A jam session's other side gets a row in the mixer, with or without separated tracks.
  const jamSession = useJamSession().session;
  /** Running connections, for the dot beside "Connect": band session and jam. */
  const connected = (band.role !== 'off' ? 1 : 0) + (jamSession != null ? 1 : 0);
  const takes = useTakes({
    engine: nativeEngine,
    project: nativeAudio ? (project?.path ?? null) : null,
    range: looping && player.loopValid && a !== null && b !== null ? [a, b] : null,
    opened: sourceVersion,
    onError: setMessage,
  });
  useBandTransport({
    player,
    speed,
    a,
    b,
    looping,
    loopValid: player.loopValid,
    setSpeed,
    setA,
    setB,
    setLooping,
    setNudge: setBandNudge,
  });
  const midiTracks = useMidiTracks({
    song: media ? midiSong : null,
    sync: scoreDocument?.recordingSync,
    prefs: midiOutPrefs,
    speed,
    allowed: band.role !== 'slave' || midiOutPrefs.asBandMember,
    position: player.position,
    isPlaying: player.isPlaying,
    songKey: media?.key ?? null,
  });
  function changeMidiOutPrefs(next: MidiOutPrefs) {
    setMidiOutPrefs(next);
    saveMidiOutPrefs(next);
  }
  /** Output names known on this device and in the open song, for new MIDI tracks. */
  const midiOutputNames = [
    ...new Set([...(midiSong?.tracks.map((x) => x.output) ?? []), ...Object.keys(midiOutPrefs.ports)]),
  ].filter(Boolean);
  const [countIn, setCountIn] = useState<CountInSettings>(defaultCountIn),
    [counting, setCounting] = useState(false);
  const countInAbort = useRef<AbortController | null>(null);
  // Leaving the recording cancels a running count-in.
  useEffect(() => () => countInAbort.current?.abort(), [media]);
  /** Play/pause; with the count-in enabled, a looped start first clicks in at the loop tempo. */
  async function playPause() {
    debugLog('play button', { looping, loopValid, a, b, countIn: countIn.enabled, mode: audioSettings.mode });
    if (masterControls()) return;
    if (takes.recording) {
      // Stopping playback ends the recording; the last take is saved.
      nativeEngine?.pause();
      player.pause();
      setCounting(false);
      await takes.stop();
      return;
    }
    if (countInAbort.current) {
      countInAbort.current.abort();
      countInAbort.current = null;
      setCounting(false);
      return;
    }
    const plan =
      countIn.enabled && looping && loopValid && !playing ? countInPlan(rhythm, countIn.bars, speed) : null;
    if (!plan || !media) return player.togglePlay();
    player.pause();
    seek(a!);
    if (nativeEngine) {
      // On the device itself, so the clicks keep time with the start (and work with ASIO).
      countOnEngine(nativeEngine, a!, plan);
      return;
    }
    const controller = new AbortController();
    countInAbort.current = controller;
    setCounting(true);
    try {
      if (await playCountIn(plan, controller.signal)) await player.togglePlay();
    } catch {
      setMessage(t('The count-in could not be started.'));
    } finally {
      if (countInAbort.current === controller) {
        countInAbort.current = null;
        setCounting(false);
      }
    }
  }
  function countOnEngine(
    engine: NativeEngine,
    from: number,
    plan: NonNullable<ReturnType<typeof countInPlan>>,
  ) {
    setCounting(true);
    engine.onCountInDone = () => {
      engine.onCountInDone = null;
      setCounting(false);
      void player.play();
    };
    engine.countIn(from, plan.clicks, plan.playAt);
  }
  /** Records takes: a count-in at the loop tempo (or 100 BPM without one), then playback. */
  async function toggleRecording() {
    if (masterControls()) return;
    if (takes.recording) return playPause();
    if (!nativeEngine || !project) return;
    const from = looping && loopValid ? a! : clock.get();
    const tempo = validBpm(rhythm.bpm) ? rhythm : { ...rhythm, bpm: 100 };
    const plan = countInPlan(looping && loopValid ? tempo : { ...tempo, firstBeat: 0 }, countIn.bars, speed);
    player.pause();
    if (!(await takes.start())) return;
    seek(from);
    if (plan) countOnEngine(nativeEngine, from, plan);
    else void player.play();
  }
  function changeTrainer(next: SpeedTrainer) {
    if (next.enabled && (!trainer.enabled || next.start !== trainer.start)) {
      setSpeed(next.start);
      setTrainerPasses(0);
    }
    setTrainer(next);
  }
  const { clock, duration, playing, loopValid } = player;
  // Hands on the instrument: the screen stays on while the song plays and a while after.
  useAwakeAroundPlayback(playing);
  // Band session: while this device follows the master's song, only the master steers playback
  // (the band session itself moves the player through player.seek and the raw setters).
  const followingMaster = band.role === 'slave' && band.follow?.state === 'ready';
  function masterControls(): boolean {
    if (followingMaster) setMessage(t('In the band session the master controls playback.'));
    return followingMaster;
  }
  function seek(time: number) {
    if (!masterControls()) player.seek(time);
  }
  /** Back to the very beginning; a loop further on is switched off so playback really starts there. */
  function toSongStart() {
    if (masterControls()) return;
    if (looping && a !== null && a > 0.05) setLooping(false);
    player.seek(0);
  }
  const [projectSaver] = useState(() =>
    createProjectSaver({
      onSaving: () => setProjectSaveState(t('Saving …')),
      onSaved: () => setProjectSaveState(t('Saved')),
      onFailed: (error) => {
        setProjectSaveState(t('Saving failed'));
        setMessage(t('The project could not be saved: {reason}', { reason: String(error) }));
      },
    }),
  );
  const [songTempo, setSongTempo] = useState<SongTempo>(defaultSongTempo);
  /** Song lyrics as LRC text; see lyrics.ts. */
  const [lyrics, setLyrics] = useState('');
  const [lyricsDisplay, setLyricsDisplay] = useState<LyricsDisplay>(loadLyricsDisplay);
  const [karaoke, setKaraoke] = useState(false);
  const [tunerOpen, setTunerOpen] = useState(false);
  const closeTuner = useCallback(() => setTunerOpen(false), []);
  /** The games view, with this game. */
  const [games, setGames] = useState<GameKind | null>(null);
  /** One of the games that listen and play the song themselves, while the player rests. */
  const earGame = games !== null && games !== 'lane';
  /** It wants one's own guitar heard. */
  const [gameHears, setGameHears] = useState(false);
  const closeKaraoke = useCallback(() => setKaraoke(false), []);
  const [lyricsView, setLyricsView] = useState(false);
  const closeLyricsView = useCallback(() => setLyricsView(false), []);
  const [instrumentView, setInstrumentView] = useState(false);
  const closeInstrumentView = useCallback(() => setInstrumentView(false), []);
  function changeLyricsDisplay(next: LyricsDisplay) {
    setLyricsDisplay(next);
    saveLyricsDisplay(next);
  }
  const lyricLines = useMemo(() => parseLyrics(lyrics), [lyrics]);
  const lyricMelody = useMemo(() => parseMelody(lyrics), [lyrics]);
  const lyricsSummary = summarizeLyrics(lyricLines);
  const timedLyrics = useMemo(() => timeLyrics(lyricLines, duration || Infinity), [lyricLines, duration]);
  /** Places the next lyrics marker while syncing (M key, MIDI). */
  const lyricsTap = useRef<(() => void) | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null),
    [noteSource, setNoteSource] = useState<'score' | 'analysis'>('score');
  /** Separated tracks of the whole song: every loop takes its tracks from them without separating again. */
  const [songStems, setSongStems] = useState<AnalysisResult | null>(null);
  const stemMix = useStemMix();
  const resetStemMix = stemMix.reset;
  // A new recording starts with fresh levels, as the mixer did when it lived in the analysis panel.
  useEffect(() => resetStemMix(), [sourceVersion, resetStemMix]);
  const [sideOpen, setSideOpenState] = useState(loadSidePanelOpen);
  const setSideOpen = useCallback((open: boolean) => {
    setSideOpenState(open);
    saveSidePanelOpen(open);
  }, []);
  const [editorChoice, setEditorChoice] = useState<EditorSection>(loadEditorSection);
  const chooseEditorSection = useCallback((id: string) => {
    if (!isEditorSection(id)) return;
    setEditorChoice(id);
    saveEditorSection(id);
  }, []);
  const toggleSidePanel = useRef(() => {});
  toggleSidePanel.current = () => setSideOpen(!sideOpen);
  loopsRef.current = loops;
  const currentRange = useRef({ a, b });
  // Chords of the score (written or worked out), shown over the waveform and in full screen.
  const chords = useMemo(() => (scoreDocument ? chordsOfScore(scoreDocument) : []), [scoreDocument]);
  // Played bars of the score, for the chords bar by bar in the lyrics full screen.
  const chartBarTimes = useMemo(() => (scoreDocument ? scoreBars(scoreDocument) : []), [scoreDocument]);
  // An old link of the score with an A/B passage over the whole recording gives way to a
  // whole-song sync (it did the same, only less precisely).
  const scoreLink =
    scoreState?.alignment &&
    !supersededAlignment(scoreState.alignment, !!scoreDocument?.recordingSync, duration)
      ? scoreState.alignment
      : null;
  const studioState = useMemo(
    () => (scoreState?.alignment && !scoreLink ? { ...scoreState, alignment: null } : scoreState),
    [scoreState, scoreLink],
  );
  /** A time in the recording as the score's time (via the link between both, if set). */
  function scoreTimeOf(time: number) {
    if (!scoreDocument) return time;
    const link = scoreLink;
    const position =
      link && validAlignment(link)
        ? mappedTime(time, link)
        : scoreDocument.recordingSync
          ? scoreTimeAt(scoreDocument.recordingSync, time)
          : time;
    return Math.max(0, Math.min(scoreDocument.duration, position));
  }
  /** A time in the score as the recording's time; the reverse of scoreTimeOf. */
  function mediaTimeOf(scoreTime: number) {
    const position = recordingTimeOf(scoreTime);
    return scoreDocument ? Math.max(0, duration > 0 ? Math.min(duration, position) : position) : position;
  }
  /** The same without an end: before the recording starts it is below zero. */
  function recordingTimeOf(scoreTime: number) {
    if (!scoreDocument) return scoreTime;
    const link = scoreLink;
    return link && validAlignment(link)
      ? link.mediaStart +
          ((scoreTime - link.scoreStart) * (link.mediaEnd - link.mediaStart)) /
            (link.scoreEnd - link.scoreStart)
      : scoreDocument.recordingSync
        ? mediaTimeAt(scoreDocument.recordingSync, scoreTime)
        : scoreTime;
  }
  /** Why a game cannot hear the guitar, and what may help. */
  function engineProblem(): EngineProblem | null {
    if (nativeEngine) return null;
    if (!nativeAudio) return { text: t('The audio engine is not running, so the guitar cannot be heard.') };
    const status = player.engineStatus;
    if (status.state === 'loading') return { text: t('The audio engine is starting …') };
    return {
      text: t('The audio engine is not running, so the guitar cannot be heard.'),
      reason: status.state === 'error' ? status.message : '',
      restart: player.restartEngine,
    };
  }
  /** Notes and recording run together. */
  const scoreSynced =
    !!scoreDocument && ((!!scoreLink && validAlignment(scoreLink)) || !!scoreDocument.recordingSync);
  /** The recording as the band of a game that teaches this track. */
  function songForGame(own: number): Song {
    const result = songStems ?? analysis;
    const text = result?.stems.length && isTauri() ? streamDescription(result) : '';
    const tracks = text ? (JSON.parse(text) as StreamDescription) : null;
    const stem = scoreDocument && result ? stemForScoreTrack(scoreDocument, result, own) : null;
    const guitar = tracks && stem !== null ? tracks.ids.indexOf(stem) : -1;
    return {
      engine: player.engine,
      synced: scoreSynced,
      mediaTime: recordingTimeOf,
      semitones: semitones + cents / 100,
      volume,
      stems:
        tracks && guitar >= 0
          ? { source: tracks.source, start: tracks.start, end: tracks.end, guitar }
          : null,
    };
  }
  /** The solo sections as passages of the recording, for the waveform. */
  const soloMarks =
    scoreDocument?.solo?.sections.map((section) => {
      const span = sectionTimes(scoreDocument, section);
      return {
        id: section.id,
        start: mediaTimeOf(span.start),
        end: mediaTimeOf(span.end),
        label: sectionName(scoreDocument.solo!, section),
      };
    }) ?? [];
  currentRange.current = { a, b };
  const [editRequest, setEditRequest] = useState(0);
  const storageFlushRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!scoreDocument) return;
    setNotes(scoreDocument.notes);
    setTracks(scoreDocument.tracks);
    setMidiName(scoreDocument.name);
    setTrack((old) =>
      scoreDocument.tracks.some((t) => t.id === old) ? old : (scoreDocument.tracks[0]?.id ?? -1),
    );
    setNoteSource(scoreDocument.origin?.kind === 'analysis' ? 'analysis' : 'score');
  }, [scoreDocument]);
  const selectedLoop =
    loops.find((loop) => loop.id === selectedLoopId && samePassage(a, b, loop.start, loop.end)) ?? null;
  // The selected loop remembers tempo, pitch, speed trainer and count-in.
  useEffect(() => {
    if (!selectedLoop) return;
    const practice = practiceFromState({ speed, semitones, trainer, countIn }, selectedLoop.practice);
    if (samePractice(practice, selectedLoop.practice)) return;
    setLoops((old) => old.map((loop) => (loop.id === selectedLoop.id ? { ...loop, practice } : loop)));
  }, [selectedLoop, speed, semitones, trainer, countIn]);
  const [midiPrefs, setMidiPrefs] = useState<MidiPrefs>(loadMidiPrefs),
    [midiLearn, setMidiLearn] = useState<MidiAction | null>(null),
    [midiLast, setMidiLast] = useState<MidiTrigger | null>(null);
  // The loops' sounds and those of the scene marks, to have their chains ready.
  const loopSounds = useMemo(
    () => [
      ...loops.map((loop) => loop.sound),
      ...(midiSong?.scenes ?? []).map((mark): LoopSound => ({
        guitar: mark.preset,
        scene: mark.scene > 1 ? mark.scene : undefined,
      })),
    ],
    [loops, midiSong],
  );
  // Without a song the Sound page opens an engine of its own once monitoring is switched on.
  const idleEngineAllowed = audioSettings.mode !== 'browser' && isTauri() && !webClient && !media;
  const sound = useSound({
    engine: nativeEngine,
    idleEngine: idleEngineAllowed && area === 'sound',
    loopSound: selectedLoop?.sound,
    loopSounds,
    projectSound,
    songKey: project?.path,
    loopKey: selectedLoop?.id,
    keepAcrossLoops: midiPrefs.sound.keepAcrossLoops,
    hearGuitar: gameHears,
    onError: setMessage,
  });
  useSceneMarks({
    song: media ? midiSong : null,
    sync: scoreDocument?.recordingSync,
    leadMs: midiOutPrefs.sceneLead,
    speed,
    position: player.position,
    onMark: sound.applyMark,
  });
  /** Sets the effect preset of `role` for one loop (none: the project's default holds). */
  function setLoopSound(loopId: string, role: Role, id: string | null) {
    setLoops((old) =>
      old.map((loop) => (loop.id === loopId ? { ...loop, sound: withRole(loop.sound, role, id) } : loop)),
    );
  }
  /** Sets the guitar preset's scene for one loop (1: the preset itself). */
  function setLoopScene(loopId: string, n: number) {
    setLoops((old) =>
      old.map((loop) => (loop.id === loopId ? { ...loop, sound: withScene(loop.sound, n) } : loop)),
    );
  }
  /** In the practice room: the selected loop's preset, or the project's without a loop. */
  function chooseSound(role: Role, id: string | null) {
    sound.clearPick();
    if (selectedLoop) setLoopSound(selectedLoop.id, role, id);
    else setProjectSound((old) => withRole(old, role, id));
  }
  /** In the practice room: the guitar preset's scene for the selected loop, or the project's. */
  function chooseScene(n: number) {
    sound.clearPick();
    if (selectedLoop) setLoopScene(selectedLoop.id, n);
    else setProjectSound((old) => withScene(old, n));
  }
  function applyPractice(loop: Loop) {
    const practice = normalizeLoopPractice(loop.practice);
    if (!practice) return;
    const state = stateFromPractice(practice);
    setTrainer(state.trainer);
    setTrainerPasses(0);
    setSpeed(state.speed);
    setSemitones(state.semitones);
    setCountIn(state.countIn);
  }
  // Song tempo unless the selected loop has its own.
  const rhythm = effectiveRhythm(selectedLoop, songTempo);
  const [tempoOpen, setTempoOpen] = useState(false);
  const [zoomRequest, setZoomRequest] = useState(0);
  const [jellyfinOpen, setJellyfinOpen] = useState(false);
  /** A video or song fetched from Jellyfin becomes a project; its loops stay with the Jellyfin item. */
  function openJellyfin(media: JellyfinFetched) {
    setJellyfinOpen(false);
    askProject({ jellyfin: media });
  }
  /** Sets the selected loop's own rhythm; null makes it follow the song tempo again. */
  function setLoopRhythm(next: LoopRhythm | null) {
    if (!selectedLoop) return;
    const id = selectedLoop.id;
    setLoops((old) =>
      old.map((loop) =>
        loop.id === id
          ? {
              ...loop,
              rhythm: next ?? { ...(loop.rhythm ?? { beatsPerBar: 4, beatUnit: 4 }), bpm: null, bars: null },
            }
          : loop,
      ),
    );
    if (next) fitToBars(next);
    else fitToBars(songTempo);
  }
  function changeSongTempo(next: SongTempo) {
    const changed =
      next.bpm !== songTempo.bpm ||
      next.beatsPerBar !== songTempo.beatsPerBar ||
      next.beatUnit !== songTempo.beatUnit ||
      (next.snap && !songTempo.snap);
    setSongTempo(next);
    if (changed && !rhythm.own) fitToBars(next, next.snap);
  }
  /** Shortens or lengthens the loop to whole bars, keeping A. */
  function fitToBars(tempo: Pick<LoopRhythm, 'bpm' | 'beatsPerBar' | 'beatUnit'>, enabled = songTempo.snap) {
    if (!enabled || !validBpm(tempo.bpm) || !validLoop(a, b, duration)) return;
    const next = snapRange({ a, b }, 'b', tempo, duration);
    if (next.b !== b) changeRange(next, null);
  }
  /** To preparing; a locked project asks first. */
  function prepare() {
    if (projectLocked) setUnlockAsked(true);
    else setPracticeMode(false);
  }
  /** True, with a message, when the open project is locked against the change. */
  function refuseLocked() {
    if (projectLocked) setMessage(t('The project is locked. Unlock it to change it.'));
    return projectLocked;
  }
  /**
   * Every A/B change goes through here. Moved markers snap to whole bars when enabled, and a
   * selected saved loop changes along with its link to the score instead of being dropped. In a
   * locked project the loop stays as saved and the markers leave it.
   */
  function changeRange(next: Range, moved: 'a' | 'b' | 'both' | null) {
    if (masterControls()) return;
    let range = next;
    if (songTempo.snap && (moved === 'a' || moved === 'b') && validLoop(range.a, range.b, duration))
      range = snapRange(range, moved, rhythm, duration);
    const loop = selectedLoop;
    restoreGeneration.current++;
    setA(range.a);
    setB(range.b);
    if (!validLoop(range.a, range.b, duration)) {
      setLooping(false);
      setSelectedLoopId(null);
      return;
    }
    if (!loop || projectLocked) {
      setSelectedLoopId(null);
      return;
    }
    const start = range.a!,
      end = range.b!;
    materialEditable.current = true;
    setLoops((old) => old.map((item) => (item.id === loop.id ? { ...item, start, end } : item)));
    setScoreState((state) =>
      state && alignmentForPractice(state.alignment ?? null, a, b)
        ? { ...state, alignment: { ...state.alignment!, mediaStart: start, mediaEnd: end } }
        : state,
    );
    if (a !== null) setOffset((value) => (Math.abs(value - a) < 0.01 ? start : value));
    setAnalysis(
      (current) =>
        analysisForRange(current, start, end) ?? analysisForRange(songStems, start, end) ?? current,
    );
  }
  // The focus view only follows the score when it is linked with the current loop.
  const scoreFollowsLoop =
    !!scoreDocument && (!!alignmentForPractice(scoreLink, a, b) || !!scoreDocument.recordingSync);
  useEffect(() => {
    if (practiceMode && (!media || area !== 'studio')) setPracticeMode(false);
  }, [practiceMode, media, area]);
  // On a phone a recording opens in the practice view; preparing is in the menu. Adjusted while
  // rendering, as React recommends, each time a recording or the studio is entered.
  const phoneEntry = phone && media && area === 'studio' ? media.url : null;
  const [seenPhoneEntry, setSeenPhoneEntry] = useState<string | null>(null);
  if (phoneEntry !== seenPhoneEntry) {
    setSeenPhoneEntry(phoneEntry);
    if (phoneEntry) setPracticeMode(true);
  }
  /** Sound or settings opened out of the song (phone menu): where "back" returns to. */
  const [returnTo, setReturnTo] = useState<{ practice: boolean } | null>(null);
  if (returnTo && area !== 'sound' && area !== 'settings' && area !== 'connect') setReturnTo(null);
  function openFromSong(target: 'sound' | 'settings' | ConnectId) {
    setReturnTo({ practice: practiceMode });
    if (target === 'settings') showSettings();
    else if (target === 'sound') setArea('sound');
    else showConnect(target);
  }
  function backToSong() {
    const practice = returnTo?.practice ?? true;
    setReturnTo(null);
    // Back in the mode it was left in, not in the practice view a newly entered song opens in.
    if (media) setSeenPhoneEntry(media.url);
    setArea('studio');
    setPracticeMode(practice);
  }

  function setSource(source: Media, projectSession?: Session) {
    restoreGeneration.current++;
    materialEditable.current = true;
    setSelectedLoopId(null);
    setRestoring(false);
    player.reset();
    const session = projectSession ?? store.current.find((s) => s.key === source.key);
    setMedia(source);
    setA(null);
    setB(null);
    setLooping(false);
    setLoops(session?.loops || []);
    setSpeed(session?.speed || 1);
    setOffset(session?.offset || 0);
    setSongTempo(normalizeSongTempo(session?.tempo ?? (source.demo ? { bpm: 100 } : undefined)));
    setLyrics(session?.lyrics ?? '');
    setCents(clampCents(session?.cents ?? 0));
    setCapo(Math.round(Math.min(11, Math.max(0, session?.capo ?? 0))) || 0);
    setEarVoice(session?.earVoice === 'guitar' ? 'guitar' : undefined);
    setProjectSound(normalizeLoopSound(session?.sound));
    setMidiSong(normalizeMidiSong(session?.midi));
    setNotes([]);
    setTracks([]);
    setTrack(-1);
    setMidiName('');
    setPeaks([]);
    setWaveState('');
    setMessage('');
    setReplaced(false);
    setBusy(false);
    midiGeneration.current++;
    setAnalysis(null);
    setSongStems(null);
    setTabDraft({ clips: [] });
    setScoreDocument(null);
    setScoreState(null);
    setScoreVersion((v) => v + 1);
    setNoteSource('score');
    setSourceVersion((value) => value + 1);
  }

  async function loadDemo() {
    if (!ready || projectTransition.current || savingLoop || busy || restoring) return;
    projectTransition.current = true;
    setProjectBusy(t('Saving the current session …'));
    try {
      await flushSession();
      setProject(null);
      setArea('studio');
      fileGeneration.current++;
      const demo = demoNotes();
      const audio = synthWav(demo, 19.2);
      setSource({
        key: 'demo-v1',
        name: 'Evening practice',
        url: URL.createObjectURL(audio.blob),
        blob: audio.blob,
        kind: 'audio',
        demo: true,
      });
      setNotes(demo);
      setTracks([{ id: 0, name: t('Acoustic sketch'), count: demo.length }]);
      setMidiName(t('Included demo notes'));
      setPeaks(peaksFrom(audio.samples));
      setBusy(false);
      setScoreDocument(
        await ensureGp7({
          id: crypto.randomUUID(),
          name: t('Demo notes'),
          notes: demo,
          tracks: [{ id: 0, name: t('Guitar'), count: demo.length }],
          duration: 19.2,
          bpm: 100,
        }),
      );
    } catch (e) {
      setProjectError(t('Could not switch the session: {reason}', { reason: String(e) }));
    } finally {
      projectTransition.current = false;
      setProjectBusy('');
    }
  }
  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([loadSessions(), listProjects()]).then(([sessions, projects]) => {
      if (cancelled) return;
      if (sessions.status === 'fulfilled') {
        store.current = sessions.value;
        legacyLoaded.current = true;
      } else setProjectError(t('Earlier practice sessions could not be loaded.'));
      if (projects.status === 'fulfilled') setRecentProjects(projects.value);
      else setProjectError(String(projects.reason));
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(
    () => () => {
      if (media?.url.startsWith('blob:')) URL.revokeObjectURL(media.url);
    },
    [media?.url],
  );
  useEffect(() => {
    if (!ready || !legacyLoaded.current || !media || project || projectTransition.current) return;
    const session: Session = {
      key: media.key,
      loops,
      speed,
      offset,
      tempo: songTempo,
      lyrics: lyrics || undefined,
      cents: cents || undefined,
      capo: capo || undefined,
      earVoice,
      sound: projectSound,
      midi: midiSong ?? undefined,
    };
    store.current = [session, ...store.current.filter((item) => item.key !== media.key)].slice(0, 100);
    const snapshot = [...store.current];
    saveQueue.current = saveQueue.current
      .catch(() => {})
      .then(() => saveSessions(snapshot))
      .catch(() =>
        setMessage(t('Practice sessions could not be saved. Please check disk space and permissions.')),
      );
  }, [
    ready,
    media?.key,
    loops,
    speed,
    offset,
    songTempo,
    lyrics,
    cents,
    capo,
    earVoice,
    projectSound,
    midiSong,
    project?.path,
  ]);
  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.code === 'Escape') {
        if (help) setHelp(false);
        // The full screen notes close themselves; the practice view stays open behind them.
        else if (!instrumentView && !games && !projectLocked) setPracticeMode(false);
        return;
      }
      const typing =
        event.target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName);
      // The sync marker also works right after clicking a sync button (buttons ignore M).
      if (
        event.code === 'KeyM' &&
        !typing &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        lyricsTap.current
      ) {
        event.preventDefault();
        lyricsTap.current();
        return;
      }
      if (
        event.target instanceof HTMLElement &&
        ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(event.target.tagName)
      )
        return;
      if (event.ctrlKey || event.metaKey || event.altKey || help || area !== 'studio') return;
      if (event.code === 'Space') {
        event.preventDefault();
        void playPause();
      }
      // Setting and recording passages belongs to the loops page (and the practice view).
      if (event.code === 'KeyR' && takes.recordable && loopKeys) void toggleRecording();
      if (event.code === 'KeyA' && loopKeys) markA();
      if (event.code === 'KeyB' && loopKeys) markB();
      if (event.code === 'KeyL' && loopKeys && loopValid && !masterControls()) setLooping((value) => !value);
      if (event.code === 'KeyF' && media && !instrumentView && !games) {
        if (practiceMode) prepare();
        else setPracticeMode(true);
      }
      if (event.code === 'KeyP') toggleSidePanel.current();
      if (event.code === 'KeyZ' && loopKeys && media && !instrumentView && !games)
        setZoomRequest((value) => value + 1);
      if (event.code === 'ArrowLeft') {
        event.preventDefault();
        seek(clock.get() - 5);
      }
      if (event.code === 'Home') {
        event.preventDefault();
        toSongStart();
      }
      if (event.code === 'ArrowRight') {
        event.preventDefault();
        seek(clock.get() + 5);
      }
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  });
  function changeMidiPrefs(next: MidiPrefs) {
    setMidiPrefs(next);
    saveMidiPrefs(next);
  }
  /** Jumps to the previous or next saved loop, by start time. */
  function stepLoop(direction: 1 | -1) {
    const sorted = [...loops].sort((x, y) => x.start - y.start);
    if (!sorted.length) return;
    const index = selectedLoop ? sorted.findIndex((l) => l.id === selectedLoop.id) : -1;
    const now = clock.get();
    const target =
      index >= 0
        ? sorted[Math.max(0, Math.min(sorted.length - 1, index + direction))]
        : direction > 0
          ? (sorted.find((l) => l.start > now + 0.05) ?? sorted[sorted.length - 1])
          : ([...sorted].reverse().find((l) => l.start < now - 0.05) ?? sorted[0]);
    if (target.id !== selectedLoop?.id) void chooseLoop(target);
  }
  function runMidiAction(action: MidiAction) {
    if (action === 'lyricsMark') return lyricsTap.current?.();
    if (action === 'nextPreset' || action === 'previousPreset')
      return sound.stepPreset(action === 'nextPreset' ? 1 : -1);
    if (action === 'nextScene' || action === 'previousScene')
      return sound.stepScene(action === 'nextScene' ? 1 : -1);
    if (action === 'guitarEffects') return sound.toggleBypass('guitar');
    if (action === 'tapDelay') return sound.tapDelay();
    if (action === 'previousSong' || action === 'nextSong') {
      // A device following the master moves with the master's songs.
      if (band.role === 'slave') return;
      const song = stepSetlist(action === 'nextSong' ? 1 : -1);
      if (song) openSetlistSong(song);
      return;
    }
    if (!media) return;
    if (action === 'playPause') void playPause();
    else if (action === 'markA') markA();
    else if (action === 'markB') markB();
    else if (action === 'toggleLoop') {
      if (loopValid && !masterControls()) setLooping((value) => !value);
    } else if (action === 'loopStart') seek(a ?? 0);
    else if (action === 'songStart') toSongStart();
    else if (action === 'seekBack') seek(clock.get() - 5);
    else if (action === 'seekForward') seek(clock.get() + 5);
    else if (action === 'previousLoop') stepLoop(-1);
    else if (action === 'nextLoop') stepLoop(1);
    else if (action === 'slower') {
      if (!masterControls()) setSpeed((value) => stepSpeed(value, -1));
    } else if (action === 'faster') {
      if (!masterControls()) setSpeed((value) => stepSpeed(value, 1));
    } else if (action === 'practiceView') {
      // A foot switch must not open a question in the middle of a song.
      if (!projectLocked) setPracticeMode((value) => !value);
    } else if (action === 'tuner' && tunerAvailable) setTunerOpen((value) => !value);
  }
  const expression = useExpressionPedal(midiPrefs, changeMidiPrefs);
  /** The last message moved the expression pedal: it is no press of a control. */
  const pedalMoved = useRef(false);
  /** In the ear games: the switch that plays the piece is being assigned, and what it does. */
  const [gameLearn, setGameLearn] = useState(false);
  const gameListen = useRef<(() => void) | null>(null);
  const midi = useMidiInput(
    midiPrefs.enabled,
    (trigger) => {
      if (pedalMoved.current) return;
      setMidiLast(trigger);
      if (gameLearn && earGame) {
        changeMidiPrefs({ ...midiPrefs, listen: trigger });
        setGameLearn(false);
        return;
      }
      if (earGame && sameTrigger(midiPrefs.listen ?? undefined, trigger)) {
        gameListen.current?.();
        return;
      }
      if (midiLearn) {
        changeMidiPrefs({ ...midiPrefs, bindings: bind(midiPrefs.bindings, midiLearn, trigger) });
        setMidiLearn(null);
        return;
      }
      const action = actionFor(midiPrefs.bindings, trigger);
      if (earGame && action && !SOUND_ACTIONS.includes(action)) return;
      if (action && area === 'studio' && !help && !projectBusy) runMidiAction(action);
    },
    (data) => {
      pedalMoved.current = expression.onMessage(data, midi.backend === 'web');
      if (pedalMoved.current) return;
      // Guitar presets by program change, scenes by a controller's value.
      if (midiLearn || gameLearn || area !== 'studio' || help || projectBusy) return;
      if (earGame && comesFrom(midiPrefs.listen, data)) return;
      const called = soundMessage(midiPrefs, data);
      if (!called) return;
      if ('preset' in called) sound.pickNumber(called.preset);
      else sound.pickScene(called.scene);
    },
  );
  function deleteLoop(id: string) {
    if (refuseLocked()) return;
    if (webClient && project && webMasterLoop(project.path, id)) return;
    if (selectedLoopId === id || loops.length === 1) {
      restoreGeneration.current++;
      setRestoring(false);
      setSelectedLoopId(null);
      setLooping(false);
      setA(null);
      setB(null);
      materialEditable.current = true;
    }
    setLoops((old) => old.filter((loop) => loop.id !== id));
    player.syncMetadata();
  }
  /** Takes a deletion back: the loop returns to its old place in the list. */
  function restoreLoop(loop: Loop, index: number) {
    setLoops((old) =>
      old.some((item) => item.id === loop.id) ? old : [...old.slice(0, index), loop, ...old.slice(index)],
    );
    player.syncMetadata();
  }
  function markA() {
    if (masterControls()) return;
    const time = clock.get();
    if (b !== null && b <= time + 0.1) {
      changeRange({ a: time, b: null }, 'a');
      setLooping(false);
    } else changeRange({ a: time, b }, 'a');
  }
  function markB() {
    if (masterControls()) return;
    const time = clock.get();
    const start = a ?? 0;
    if (time - start < 0.1) {
      setMessage(t('Point B must be at least 0.1 seconds after A.'));
      return;
    }
    changeRange({ a: start, b: time }, 'b');
    setLooping(true);
    setMessage('');
  }
  /** Saves the A/B passage as a loop, or the given passage (e.g. a solo section). */
  function saveLoop(passage?: { start: number; end: number; name: string }) {
    if ((!passage && !loopValid) || savingLoop || refuseLocked()) return;
    const start = passage ? passage.start : a!,
      end = passage ? passage.end : b!;
    if (!(end > start)) return;
    setSavingLoop(true);
    if (loops.length >= 500) {
      setSavingLoop(false);
      setMessage(t('500 loops are already saved for this file.'));
      return;
    }
    // A loop is a plain passage: notes, sync and analysis belong to the whole song.
    const id = crypto.randomUUID();
    setLoops((old) => [
      ...old,
      {
        id,
        name: passage?.name || loopName.trim() || `Passage ${old.length + 1}`,
        start,
        end,
        rhythm: { bpm: null, beatsPerBar: 4, beatUnit: 4, bars: null },
        practice: practiceFromState({ speed, semitones, trainer, countIn }),
      },
    ]);
    if (passage) changeRange({ a: start, b: end }, 'both');
    setSelectedLoopId(id);
    if (!passage) setLoopName('');
    setSavingLoop(false);
  }

  /** Jumps to a saved loop. Notes, sync and analysis belong to the song and stay as they are. */
  function chooseLoop(loop: Loop) {
    if (masterControls()) return;
    // Running score requests (tab capture, fitting) belong to the previous passage.
    restoreGeneration.current++;
    setSelectedLoopId(loop.id);
    applyPractice(loop);
    setA(loop.start);
    setB(loop.end);
    setLooping(true);
    seek(loop.start);
  }
  /** What the games can be played with, and what of it is set now. */
  const gamesShown = games !== null && !!media && !!scoreDocument && area === 'studio';
  const passages =
    gamesShown || practiceMode
      ? scoreDocument
        ? gamePassages({
            doc: scoreDocument,
            track,
            loops,
            a,
            b,
            valid: loopValid,
            // The notes of the demo are those it is played from.
            synced: scoreSynced || !!media?.demo,
            toScore: scoreTimeOf,
            toMedia: mediaTimeOf,
          })
        : []
      : [];
  const passageSet = currentPassage(passages, { a, b, selectedId: selectedLoopId });
  /** Sets a passage of the games, which then is the one being practised too; null is the whole song. */
  function pickPassage(passage: GamePassage | null) {
    if (masterControls()) return;
    if (!passage) return setLooping(false);
    const loop = loops.find((item) => passage.id === `loop-${item.id}`);
    if (loop) return chooseLoop(loop);
    restoreGeneration.current++;
    setSelectedLoopId(null);
    setA(passage.start);
    setB(passage.end);
    setLooping(true);
    seek(passage.start);
  }
  function playGame(kind: GameKind) {
    // The games that listen play the song themselves.
    if (kind !== 'lane') player.pause();
    setGameLearn(false);
    saveGameKind(kind);
    setGames(kind);
  }
  function openGames() {
    const kind = loadGameKind();
    if (!followingMaster) {
      const first = firstPassage(passages, passageSet, looping && loopValid, kind === 'lane');
      if (first && (first !== passageSet || !looping)) pickPassage(first);
    }
    playGame(kind);
  }
  /**
   * Separated tracks go straight into the mixer. Detected notes never replace the score on their own:
   * they wait in the review until they are taken over or discarded.
   */
  function acceptAnalysis(result: AnalysisResult) {
    const range = currentRange.current;
    if (!samePassage(range.a, range.b, result.start, result.end)) return;
    materialEditable.current = true;
    if (isSongStems(result, duration)) setSongStems(result);
    const saved =
      loopsRef.current.find(
        (l) => l.id === selectedLoopId && samePassage(range.a, range.b, l.start, l.end),
      ) || loopsRef.current.find((l) => samePassage(range.a, range.b, l.start, l.end));
    if (saved) setSelectedLoopId(saved.id);
    const next: AnalysisResult = hasDetectedNotes(result) ? { ...result, notesReview: 'pending' } : result;
    setAnalysis(next);
    if (hasDetectedNotes(next))
      setMessage(t('Notes detected. Check them below and take them over when they are usable.'));
  }
  function setNotesReview(review: NotesReview) {
    materialEditable.current = true;
    setAnalysis((current) => (current ? { ...current, notesReview: review } : current));
  }
  /** Replaces the active score after an explicit decision and keeps the previous one for restoring. */
  async function takeOverScore(
    document: ScoreDocument,
    range: { start: number; end: number } | null,
    target: number | 'all' = 'all',
  ) {
    if (restoring || projectTransition.current) throw new Error(t('Please wait until the loop is loaded.'));
    const request = restoreGeneration.current;
    const next =
      target !== 'all' && scoreDocument
        ? await replaceScoreTrack(scoreDocument, document, target)
        : await ensureGp7({ ...document, id: crypto.randomUUID() });
    if (request !== restoreGeneration.current) throw new Error(t('The chosen loop has changed.'));
    materialEditable.current = true;
    const track = target !== 'all' ? target : (next.tracks[0]?.id ?? -1);
    flushSync(() => {
      setTabDraft((old) => ({
        ...old,
        previousScore: scoreDocument ? serializeScore(scoreDocument) : undefined,
      }));
      setScoreDocument(next);
      setScoreVersion((v) => v + 1);
      setTrack(track);
      if (range) setOffset(range.start);
      setScoreState({
        track,
        start: 0,
        end: next.duration,
        speed: 1,
        loop: true,
        alignment: range
          ? { scoreStart: 0, scoreEnd: next.duration, mediaStart: range.start, mediaEnd: range.end }
          : null,
      });
    });
    await storageFlushRef.current();
  }
  async function restorePreviousScore() {
    const previous = tabDraft.previousScore;
    if (!previous) return;
    const doc = await ensureGp7(restoreScore(previous));
    materialEditable.current = true;
    flushSync(() => {
      setTabDraft((old) => ({
        ...old,
        previousScore: scoreDocument ? serializeScore(scoreDocument) : undefined,
      }));
      setScoreDocument(doc);
      setScoreVersion((v) => v + 1);
      setTrack(doc.tracks[0]?.id ?? -1);
      setScoreState(null);
    });
    setMessage(t('The previous score is back. The replaced one can be restored the same way.'));
    await storageFlushRef.current();
  }
  /** Removes the score of the loop (or workspace); it stays restorable like a replaced score. */
  async function removeScore() {
    if (!scoreDocument || restoring || projectTransition.current) return;
    materialEditable.current = true;
    player.pause();
    flushSync(() => {
      setTabDraft((old) => ({ ...old, previousScore: serializeScore(scoreDocument) }));
      setScoreDocument(null);
      setScoreState(null);
      setScoreVersion((v) => v + 1);
      setNotes([]);
      setTracks([]);
      setTrack(-1);
      setMidiName('');
      setPracticeMode(false);
    });
    setMessage(
      selectedLoop
        ? t('Score removed from the loop „{name}“. It can be restored.', { name: selectedLoop.name })
        : t('Score removed. It can be restored.'),
    );
    await storageFlushRef.current();
  }
  /** Creates an empty guitar score for the loop and opens the editor. */
  async function startEmptyScore() {
    try {
      const loop =
        selectedLoop && samePassage(a, b, selectedLoop.start, selectedLoop.end) ? selectedLoop : null;
      const seconds = loopValid ? b! - a! : null;
      const doc = await emptyScoreDocument({
        name: loop?.name || t('New score'),
        trackName: t('Guitar'),
        seconds,
        rhythm: validBpm(rhythm.bpm) ? { ...rhythm, bars: null } : null,
      });
      await takeOverScore(doc, loopValid ? { start: a!, end: b! } : null);
      setEditRequest((value) => value + 1);
      setMessage(
        loopValid
          ? t('Empty score created for the passage and linked with A/B. The editor opens.')
          : t('Empty score created. The editor opens.'),
      );
    } catch (e) {
      setMessage(t('The empty score could not be created: {reason}', { reason: String(e) }));
    }
  }
  useEffect(() => {
    if (!media || media.demo) return;
    const controller = new AbortController();
    let active = true;
    setWaveState(t('Reading the waveform …'));
    void readWaveform(media.blob ?? media.url, controller.signal)
      .then((value) => {
        if (active) {
          setPeaks(value);
          setWaveState('');
        }
      })
      .catch((error) => {
        if (active)
          setWaveState(t('Waveform not available: {reason}', { reason: String(error?.message ?? error) }));
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [media, sourceVersion]);
  async function loadFile(file: File) {
    if (hasOpenEditor()) return;
    if (/\.(mid|midi|gp3|gp4|gp5|gpx|gp)$/i.test(file.name)) {
      await loadMidi(file);
      return;
    }
    const kind =
      file.type.startsWith('video') || /\.(mp4|webm|mov|mkv|m4v)$/i.test(file.name) ? 'video' : 'audio';
    if (
      !file.type.startsWith('audio') &&
      !file.type.startsWith('video') &&
      !/\.(mp3|wav|flac|ogg|m4a|aac|mp4|webm|mov|mkv|m4v)$/i.test(file.name)
    ) {
      setMessage(t('Please choose an audio, video, MIDI or Guitar Pro file.'));
      return;
    }
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    // Every recording is a project; only the browser without the app still plays it as it is.
    if (isTauri()) {
      // The web view hands over the file without its path: a copy is staged for the project.
      if (file.size > 512 * 1024 * 1024) {
        setMessage(
          mobileApp
            ? t('On Android, recordings up to 512 MB can be used for projects.')
            : t('Recordings over 512 MB cannot be dropped in. Please use “Choose recording”.'),
        );
        return;
      }
      setMessage(t('Preparing the recording …'));
      try {
        const path = await stageMedia(file);
        setMessage('');
        askProject({ path, fileName: file.name, sessionKey: key });
      } catch (e) {
        setMessage(String(e));
      }
      return;
    }
    fileGeneration.current++;
    setSource({
      key,
      name: file.name,
      url: URL.createObjectURL(file),
      blob: file,
      kind,
    });
  }
  /** Files dropped beside the marked places, on the desktop (`fileDrag.ts`). */
  async function dropOnWindow([file]: DroppedFile[]) {
    if (hasOpenEditor()) return;
    if (fitsEnding(file.name, SCORE_EXTENSIONS)) {
      try {
        await loadMidi(await readDropped(file));
      } catch (e) {
        setMessage(String(e));
      }
    } else if (fitsEnding(file.name, MEDIA_EXTENSIONS)) askProject({ path: file.path });
    else setMessage(t('Please choose an audio, video, MIDI or Guitar Pro file.'));
  }
  const windowDrag = useWindowDrop(
    WINDOW_ENDINGS,
    canDropFiles && area === 'studio' && !wizard && !webClient,
    (files) => void dropOnWindow(files),
  );
  async function chooseMedia() {
    if (!isTauri() || mobileApp) {
      mediaInput.current?.click();
      return;
    }
    try {
      const path = await open({
        multiple: false,
        directory: false,
        filters: [
          {
            name: 'Musik & Video',
            extensions: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'mp4', 'webm', 'mov', 'mkv'],
          },
        ],
      });
      if (path) askProject({ path });
    } catch {
      setMessage(t('The file dialog could not be opened. You can also drag the file into the window.'));
    }
  }
  /** Loads a Guitar Pro or MIDI file as the song's notes; false when it could not be read. */
  async function loadMidi(file: File): Promise<boolean> {
    if (refuseLocked()) return false;
    const generation = ++midiGeneration.current;
    restoreGeneration.current++;
    setRestoring(false);
    materialEditable.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (file.size > 20 * 1024 * 1024) throw new Error(t('Score files may be at most 20 MB.'));
      const buffer = await file.arrayBuffer();
      const parsed = /\.(gp3|gp4|gp5|gpx|gp)$/i.test(file.name)
        ? await parseGuitarPro(buffer)
        : parseMidi(buffer);
      if (generation !== midiGeneration.current) return false;
      materialEditable.current = true;
      const doc = await ensureGp7({
        ...parsed,
        id: crypto.randomUUID(),
        name: file.name,
        gp: /\.(gp3|gp4|gp5|gpx|gp)$/i.test(file.name) ? buffer : undefined,
        midi: /\.(mid|midi)$/i.test(file.name) ? buffer : undefined,
      });
      if (generation === midiGeneration.current) {
        setScoreState(null);
        setScoreVersion((v) => v + 1);
        setScoreDocument(doc);
        return true;
      }
      return false;
    } catch (error) {
      if (generation === midiGeneration.current)
        setMessage(error instanceof Error ? error.message : t('The score file could not be read.'));
      return false;
    } finally {
      if (generation === midiGeneration.current) setBusy(false);
    }
  }

  async function resizeLoopToScore(document: ScoreDocument, useFirstBeat: boolean) {
    if (!selectedLoop || restoring || projectTransition.current)
      throw new Error(t('Please choose the saved loop again.'));
    const loop = selectedLoop,
      request = restoreGeneration.current;
    const next = await ensureGp7({ ...document, id: crypto.randomUUID() });
    if (
      request !== restoreGeneration.current ||
      !samePassage(currentRange.current.a, currentRange.current.b, loop.start, loop.end)
    )
      throw new Error(t('The chosen loop has changed.'));
    const resized = loopForScore(loop, next, duration, useFirstBeat);
    player.pause();
    restoreGeneration.current++;
    midiGeneration.current++;
    materialEditable.current = true;
    flushSync(() => {
      setLoops((old) => old.map((item) => (item.id === loop.id ? resized : item)));
      setA(resized.start);
      setB(resized.end);
      setLooping(true);
      setTabDraft((old) => ({
        ...old,
        previousScore: scoreDocument ? serializeScore(scoreDocument) : old.previousScore,
      }));
      setScoreDocument(next);
      setScoreVersion((v) => v + 1);
      setTrack(next.tracks[0]?.id ?? -1);
      setOffset(resized.start);
      setAnalysis(analysisForRange(analysis, resized.start, resized.end));
      setScoreState({
        track: next.tracks[0]?.id ?? -1,
        start: 0,
        end: next.duration,
        speed: 1,
        loop: true,
        alignment: {
          scoreStart: 0,
          scoreEnd: next.duration,
          mediaStart: resized.start,
          mediaEnd: resized.end,
        },
      });
    });
    seek(resized.start);
    await storageFlushRef.current();
    setMessage(
      t(
        'Loop and score are matched to {seconds} s. A: {a} s · B: {b} s. Turn on “Follow recording” in the score player.',
        { seconds: next.duration.toFixed(3), a: resized.start.toFixed(3), b: resized.end.toFixed(3) },
      ),
    );
  }
  async function applyTabScore(document: ScoreDocument, align: boolean) {
    if (!selectedLoop || restoring || projectTransition.current)
      throw new Error(t('Please choose the saved loop again.'));
    const request = restoreGeneration.current,
      loop = selectedLoop;
    const next = await ensureGp7({ ...document, id: crypto.randomUUID() });
    if (
      request !== restoreGeneration.current ||
      !samePassage(currentRange.current.a, currentRange.current.b, loop.start, loop.end)
    )
      throw new Error(t('The chosen loop has changed.'));
    if (align && !loopScoreFit(next, loop).canAlign)
      throw new Error(t('Check the bar count and loop data first.'));
    materialEditable.current = true;
    flushSync(() => {
      setTabDraft((old) => ({
        ...old,
        previousScore: scoreDocument ? serializeScore(scoreDocument) : old.previousScore,
      }));
      setScoreDocument(next);
      setScoreVersion((v) => v + 1);
      setOffset(loop.start);
      setTrack(next.tracks[0]?.id ?? -1);
      setScoreState({
        track: next.tracks[0]?.id ?? -1,
        start: 0,
        end: next.duration,
        speed: 1,
        loop: true,
        alignment: align
          ? { scoreStart: 0, scoreEnd: next.duration, mediaStart: loop.start, mediaEnd: loop.end }
          : null,
      });
    });
    await storageFlushRef.current();
  }
  /** Assigns a separated track to a score track by hand (undefined: automatic again). */
  async function changeStemMap(track: number, stem: number | null | undefined) {
    if (!scoreDocument) return;
    const stemMap = { ...scoreDocument.stemMap };
    if (stem === undefined) delete stemMap[track];
    else stemMap[track] = stem;
    const next = { ...scoreDocument, stemMap: Object.keys(stemMap).length ? stemMap : undefined };
    flushSync(() => setScoreDocument(next));
    await storageFlushRef.current();
  }
  /** Stores the solo sections with the score, so band tablets get them too. */
  async function changeSolo(solo: SoloSetup | undefined) {
    if (!scoreDocument) return;
    flushSync(() => setScoreDocument({ ...scoreDocument, solo }));
    await storageFlushRef.current();
  }
  /** Keys set by hand belong to the score, like the solo sections. */
  async function changeKeys(keys: ScoreDocument['keys']) {
    if (!scoreDocument) return;
    flushSync(() => setScoreDocument({ ...scoreDocument, keys }));
    await storageFlushRef.current();
  }
  async function changeRecordingSync(sync: ScoreSync | undefined) {
    if (!scoreDocument) return;
    flushSync(() => setScoreDocument({ ...scoreDocument, recordingSync: sync }));
    await storageFlushRef.current();
  }
  async function commitScore(next: ScoreDocument) {
    const state = scoreDocument ? reconcileScoreState(scoreDocument, next, scoreState) : scoreState;
    flushSync(() => {
      setScoreDocument(next);
      setScoreState(state);
      if (scoreState?.alignment && !state?.alignment)
        setMessage(
          t('The note length or rhythm has changed. Please link the score passage with the recording again.'),
        );
    });
    await storageFlushRef.current();
    if (!project && !selectedLoopId)
      setMessage(t('Score taken over. Save an A/B passage to attach it to a loop permanently.'));
  }
  function showStem(result: AnalysisResult, id: number, useScore = true) {
    if (useScore && scoreDocument) {
      const mapped = scoreTrackForStem(scoreDocument, result, id),
        stem = result.stems.find((s) => s.id === id);
      if (mapped === null) {
        setMessage(
          stem?.notes.length === 0
            ? `${t(
                '{name}: the analysis model found no reliable notes in this passage. You can still listen to the audio track.',
                { name: stem.name },
              )} ${stem.warning ?? ''}`
            : t('The active score has no matching track for {name} or belongs to a different passage.', {
                name: stem?.name ?? t('this instrument'),
              }),
        );
        return;
      }
      setTrack(mapped);
      setOffset(result.start);
      setNoteSource(scoreDocument.origin?.kind === 'analysis' ? 'analysis' : 'score');
      return;
    }
    setNotes(result.stems.flatMap((stem) => stem.notes));
    setTracks(result.stems.map((stem) => ({ id: stem.id, name: stem.name, count: stem.notes.length })));
    setTrack(id);
    setOffset(result.start);
    setNoteSource('analysis');
    setMidiName(`Analyse · ${formatTime(result.start)} – ${formatTime(result.end)}`);
  }
  /** Puts a restored loop or workspace material into the studio in one synchronous step. */
  function applyRestored({ material, savedScore, track: restoredTrack }: RestoredMaterial) {
    setScoreState(material.scoreState);
    setTabDraft(material.tabDraft ?? { clips: [] });
    if (material.analysis) {
      setAnalysis(material.analysis);
      if (!material.score) showStem(material.analysis, material.analysisTrack, false);
    }
    if (savedScore) {
      setScoreDocument(savedScore);
      setScoreVersion((v) => v + 1);
    }
    if (restoredTrack !== null) setTrack(restoredTrack);
    setOffset(material.offset);
  }

  async function flushSession() {
    await flushOpenEditor();
    await storageFlushRef.current();
  }
  function cancelAutosave() {
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
  }
  async function flushStorage() {
    cancelAutosave();
    const forced = persistProject(true);
    await saveQueue.current;
    await (forced ?? projectSaver.latest());
  }
  storageFlushRef.current = flushStorage;
  flushRef.current = flushSession;
  async function refreshProjects() {
    try {
      setRecentProjects(await listProjects());
    } catch (e) {
      setProjectError(String(e));
    }
  }
  async function forgetFromList(paths: string[]) {
    try {
      await forgetProjects(paths);
    } catch (e) {
      setProjectError(String(e));
    }
    await refreshProjects();
  }
  async function removeProject(path: string) {
    if (projectTransition.current || path === project?.path) return;
    projectTransition.current = true;
    setProjectError('');
    setProjectBusy(t('Deleting the project …'));
    try {
      await deleteProject(path);
    } catch (e) {
      setProjectError(String(e));
    } finally {
      projectTransition.current = false;
      setProjectBusy('');
    }
    await refreshProjects();
  }
  function showProjects() {
    player.pause();
    setDragging(false);
    setArea('projects');
    void refreshProjects();
  }
  /** A recording to practise with: it opens the new-project wizard filled in with it. */
  function askProject(from: CreateFrom) {
    showProjects();
    openWizard({ from });
  }
  function openWizard(start: Omit<WizardOpen, 'id'>) {
    setProjectError('');
    wizardWork.reset();
    setWizard({ ...start, id: freshId() });
  }
  async function applyProject(loaded: OpenProject) {
    clearStarts();
    setAfterWizard(null);
    projectsApplied.current++;
    projectLoading.current = true;
    fileGeneration.current++;
    setProject(loaded);
    setSource(
      {
        key: 'project:' + loaded.path,
        name: loaded.snapshot.media.name,
        kind: loaded.snapshot.media.kind,
        url: fileSrc(loaded.mediaPath),
        nativePath: webClient ? undefined : loaded.mediaPath,
      },
      loaded.snapshot.session,
    );
    const w = loaded.snapshot.workspace;
    setA(w.a);
    setB(w.b);
    setLooping(w.looping);
    setView(w.view);
    setVolume(w.volume);
    setSelectedLoopId(w.selectedLoopId);
    player.seekWhenReady(w.a ?? 0);
    setRestoring(true);
    let restored = true;
    try {
      if (w.songMaterialId) {
        const song = await loadMaterial(w.songMaterialId, loaded.path);
        setSongStems(song.analysis);
      }
      materialEditable.current = false;
      const material = await songMaterialFrom(
        w.materialId,
        loaded.snapshot.session.loops,
        w.selectedLoopId,
        (id) => loadMaterial(id, loaded.path),
      );
      if (material) applyRestored(await restoreMaterial(material));
      materialEditable.current = true;
      setMessage(
        loaded.warnings.length
          ? loaded.warnings.join('\n')
          : t('Project opened. Recording, loops and notes are restored.'),
      );
    } catch (e) {
      restored = false;
      setMessage(
        t('Project opened, but the latest notes could not be loaded: {reason}', { reason: String(e) }),
      );
    } finally {
      setRestoring(false);
      projectLoading.current = false;
      setProjectSaveState(restored ? t('Saved') : t('Check note data – automatic saving paused'));
      setArea('studio');
    }
  }
  async function selectProject(path: string) {
    if (!ready || projectTransition.current || savingLoop || busy || restoring) return;
    projectTransition.current = true;
    player.pause();
    setProjectBusy(t('Saving the current session …'));
    setProjectError('');
    try {
      await flushSession();
      setProjectBusy(t('Opening the project …'));
      const loaded = await openProject(path);
      await applyProject(loaded);
      await refreshProjects();
    } catch (e) {
      setProjectError(String(e));
    } finally {
      projectTransition.current = false;
      setProjectBusy('');
    }
  }
  /** Creates a project and opens it; false when that failed (the error is in `projectError`). */
  async function newProject(input: NewProject): Promise<boolean> {
    if (!ready || projectTransition.current || savingLoop || busy || restoring) return false;
    projectTransition.current = true;
    player.pause();
    setProjectError('');
    setProjectBusy(t('Preparing the project …'));
    let unlisten: (() => void) | undefined;
    try {
      await flushSession();
      const sessionKey = input.sessionKey ?? input.source;
      let initial: Session = { key: sessionKey, loops: [], speed: 1, offset: 0 },
        workspace = emptyWorkspace();
      if (input.inheritCurrent) {
        if (project || !media) throw new Error(t('Please open a recording without a project first.'));
        let source = media.nativePath;
        if (!source && media.blob) {
          if (media.blob.size > 512 * 1024 * 1024 && mobileApp)
            throw new Error(t('On Android, recordings up to 512 MB can be used for projects.'));
          if (media.blob.size > 512 * 1024 * 1024) {
            setProjectBusy(t('Please choose the original recording for this project …'));
            const original = await open({
              title: t('Choose the original file of the current recording'),
              multiple: false,
              filters: [
                {
                  name: 'Audio / Video',
                  extensions: [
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
                  ],
                },
              ],
            });
            if (typeof original !== 'string') return false;
            source = original;
          } else source = await stageMedia(media.blob);
        }
        if (!source) throw new Error(t('The recording is missing.'));
        input = {
          ...input,
          source,
          mediaName: media.demo ? media.name + '.wav' : mediaFileName(media.name, source),
        };
        initial = {
          key: media.key,
          loops: loopsRef.current,
          speed,
          offset,
          tempo: songTempo,
          lyrics: lyrics || undefined,
          cents: cents || undefined,
          capo: capo || undefined,
          earVoice,
          sound: projectSound,
          midi: midiSong ?? undefined,
        };
        const projectScore =
          scoreDocument ??
          (media.demo
            ? { id: crypto.randomUUID(), name: t('Demo notes'), notes, tracks, duration, bpm: 100 }
            : null);
        const materialId = await saveMaterial({
          version: 1,
          analysis,
          score: projectScore ? serializeScore(projectScore) : null,
          scoreState,
          tabDraft,
          analysisTrack: track,
          offset,
        });
        workspace = {
          materialId,
          songMaterialId: songStems
            ? await saveMaterial({
                version: 1,
                analysis: songStems,
                score: null,
                scoreState: null,
                analysisTrack: -1,
                offset: songStems.start,
              })
            : null,
          selectedLoopId: initial.loops.some((l) => l.id === selectedLoopId) ? selectedLoopId : null,
          a,
          b,
          looping,
          view,
          volume,
        };
      } else {
        const previous = store.current.find(
          (s) => s.key.replaceAll('\\', '/').toLowerCase() === sessionKey.replaceAll('\\', '/').toLowerCase(),
        );
        if (previous) initial = previous;
      }
      unlisten = await listen<{ percent: number; message: string }>('project-progress', (e) =>
        setProjectBusy(`${e.payload.message} ${Math.floor(e.payload.percent)} %`),
      );
      const loaded = await createProject(input, initial, workspace);
      // The picture from Jellyfin; without one the projects page takes another.
      if (initial.key.startsWith('jellyfin:')) void fetchJellyfinCover(loaded.path, initial.key);
      await applyProject(loaded);
      // The wizard says that the project is there; the message would cover its steps.
      if (!loaded.warnings.length) setMessage('');
      await refreshProjects();
      return true;
    } catch (e) {
      setProjectError(String(e));
      return false;
    } finally {
      unlisten?.();
      projectTransition.current = false;
      setProjectBusy('');
    }
  }
  /** Gives a project another recording, or brings the replaced one back (`null`), and opens it; false when that failed. */
  async function changeRecording(path: string, recording: NewRecording | null): Promise<boolean> {
    if (!ready || projectTransition.current || savingLoop || busy || restoring) return false;
    projectTransition.current = true;
    player.pause();
    setProjectError('');
    setProjectBusy(t('Saving the current session …'));
    let unlisten: (() => void) | undefined;
    try {
      if (takes.recording) await takes.stop();
      await flushSession();
      setProjectBusy(t('Replacing the recording …'));
      unlisten = await listen<{ percent: number; message: string }>('project-progress', (e) =>
        setProjectBusy(`${e.payload.message} ${Math.floor(e.payload.percent)} %`),
      );
      const loaded = recording
        ? await replaceRecording(path, recording.source, recording.mediaName)
        : await restoreRecording(path);
      if (recording?.jellyfinKey) void fetchJellyfinCover(loaded.path, recording.jellyfinKey);
      // Tracks and a sync still being worked out belong to the recording before.
      wizardWork.reset();
      await applyProject(loaded);
      if (!loaded.warnings.length)
        setMessage(recording ? '' : t('The previous recording is back, with its loops, takes and tracks.'));
      // The wizard says so itself.
      setReplaced(!!recording && !wizard);
      await refreshProjects();
      return true;
    } catch (e) {
      setProjectError(String(e));
      return false;
    } finally {
      unlisten?.();
      projectTransition.current = false;
      setProjectBusy('');
    }
  }
  /**
   * Locks a project against changes, or unlocks it. The open one is saved before; unlocked, it is
   * read again, so what was only tried out while locked (a sound, notes of another track) is gone.
   */
  async function changeLock(path: string, locked: boolean, thenPrepare = false) {
    if (!ready || projectTransition.current || savingLoop || busy || restoring) return;
    const isOpen = path === project?.path;
    if (locked && isOpen && (wizardWork.work.phase === 'separating' || wizardWork.work.phase === 'syncing')) {
      setMessage(t('The tracks and notes are still being prepared. Lock the project when that is done.'));
      return;
    }
    projectTransition.current = true;
    setProjectError('');
    try {
      if (isOpen) {
        if (!locked) player.pause();
        if (takes.recording) await takes.stop();
        await flushSession();
      }
      await lockProject(path, locked);
      if (isOpen && locked) {
        setProject((open) => open && { ...open, snapshot: { ...open.snapshot, locked: true } });
        setPracticeMode(true);
        setMessage(t('Locked. The song can only be practised now.'));
      } else if (isOpen) {
        const back = area;
        await applyProject(await openProject(path));
        setArea(back);
        if (back === 'studio') setPracticeMode(!thenPrepare);
      }
      await refreshProjects();
    } catch (e) {
      if (area === 'projects') setProjectError(String(e));
      else setMessage(String(e));
    } finally {
      projectTransition.current = false;
    }
  }
  function persistProject(force = false): Promise<void> | undefined {
    if (
      !project ||
      !ready ||
      restoring ||
      projectLoading.current ||
      (projectTransition.current && !force) ||
      !materialEditable.current
    )
      return;
    const path = project.path,
      generation = fileGeneration.current;
    return projectSaver.save({
      path,
      isCurrent: () => generation === fileGeneration.current && projectRef.current?.path === path,
      analysis,
      scoreDocument,
      scoreState,
      tabDraft,
      track,
      offset,
      speed,
      tempo: songTempo,
      lyrics: lyrics || undefined,
      cents: cents || undefined,
      capo: capo || undefined,
      earVoice,
      sound: projectSound,
      midi: midiSong ?? undefined,
      loops,
      songStems,
      workspace: { selectedLoopId, a, b, looping, view, volume },
    });
  }
  // Autosave after a short pause instead of on every change (e.g. while dragging a slider).
  // Switching projects and closing the window flush immediately via flushStorage().
  useEffect(() => {
    cancelAutosave();
    autosaveTimer.current = setTimeout(() => {
      autosaveTimer.current = null;
      void persistProject();
    }, AUTOSAVE_DELAY_MS);
    return cancelAutosave;
  }, [
    project?.path,
    ready,
    restoring,
    loops,
    speed,
    songTempo,
    lyrics,
    cents,
    capo,
    earVoice,
    projectSound,
    midiSong,
    offset,
    a,
    b,
    looping,
    view,
    volume,
    selectedLoopId,
    analysis,
    songStems,
    scoreDocument,
    scoreState,
    tabDraft,
    track,
    saveAttempt,
  ]);
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false,
      unlisten: (() => void) | undefined;
    const win = getCurrentWindow();
    void win
      .onCloseRequested(
        closeAfterSaving({
          transition: projectTransition,
          hasProject: () => !!projectRef.current || hasOpenEditor(),
          flush: () => flushRef.current(),
          onBusy: setProjectBusy,
          onError: (e) => {
            setProjectError(String(e));
            setMessage(t('The project could not be saved before closing: {reason}', { reason: String(e) }));
          },
        }),
      )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((e) => setProjectError(String(e)));
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // Every loop inside the song takes its tracks from the separation of the whole song, also a saved
  // loop that has no tracks of its own yet.
  useEffect(() => {
    if (restoring || a === null || b === null || !songStems) return;
    if (analysis && samePassage(a, b, analysis.start, analysis.end)) return;
    const derived = analysisForRange(songStems, a, b);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (derived) setAnalysis(derived);
  }, [restoring, a, b, songStems, analysis]);
  // A whole-song separation from an earlier session is still in the analysis cache.
  const songSource = media?.nativePath ?? null;
  useEffect(() => {
    if (!songSource || !isTauri() || songStems || !(duration > 0) || duration > SEPARATE_MAX_SECONDS) return;
    let cancelled = false;
    findCachedAnalysis(songSource, 0, duration)
      .then((cached) => {
        if (!cancelled && isSongStems(cached, duration)) setSongStems(cached);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [songSource, duration, songStems]);
  // Automatic lyrics sync listens to the separated vocals when they cover the whole song.
  const playerDuration = player.duration;
  const lyricsAlignSource = useMemo<AlignSource | null>(() => {
    if (!media || !isTauri()) return null;
    const song = songStems ?? analysis;
    const vocals = song?.stems.find((stem) => stem.path && (stem.id === 3 || /vocal/i.test(stem.name)));
    if (vocals && song && song.start <= 0.5 && playerDuration && song.end >= playerDuration - 0.5)
      return {
        url: fileSrc(vocals.path),
        vocals: true,
        offset: song.start - (vocals.audioOffset ?? 0),
      };
    return { url: media.url, vocals: false, offset: 0 };
  }, [media, analysis, songStems, playerDuration]);
  // What the automatic score sync listens to: the separated tracks of the whole song, or the
  // recording. Not in the browser (no native part there).
  const scoreAutoSource = useMemo(
    () =>
      media && scoreDocument && isTauri() && !webClient
        ? autoSyncSource(scoreDocument, media.url, songStems ?? analysis, playerDuration, fileSrc)
        : null,
    [media, scoreDocument, songStems, analysis, playerDuration],
  );
  /** The recording open in the studio without a project, to be taken over into one. */
  const currentRecording =
    !project && media
      ? { path: media.nativePath || t('(current recording in the studio)'), name: media.name }
      : undefined;
  /** The wizard is done: straight to practising, or first to the lyrics if their sync waits. */
  function finishWizard(choice: WizardFinish) {
    setWizard(null);
    if (!projectRef.current) return;
    clearStarts();
    setArea('studio');
    if (!choice.lyricsSync) {
      chooseEditorSection('loops');
      setPracticeMode(true);
      return;
    }
    requestStart('lyrics');
    setPracticeMode(false);
    setAfterWizard({ lyrics: false });
    chooseEditorSection('lyrics');
  }
  /** The button after a sync the wizard started: on to the lyrics if they still wait, else practise. */
  const wizardNext = afterWizard
    ? afterWizard.lyrics && editorChoice !== 'lyrics'
      ? { label: t('Next: sync the lyrics'), run: () => chooseEditorSection('lyrics') }
      : {
          label: t('To the practice view'),
          run: () => {
            setAfterWizard(null);
            setPracticeMode(true);
          },
        }
    : undefined;
  const separateSong =
    media && !webClient && duration > 0 && duration <= SEPARATE_MAX_SECONDS
      ? () => {
          changeRange({ a: 0, b: duration }, 'both');
          setLooping(false);
          chooseEditorSection('score');
        }
      : undefined;
  // The wizard's last step: tracks for the mixer, then the score synced to them. It runs here, so
  // it goes on when the wizard is closed (tablets and phones wait for the PC).
  const wizardWork = useWizardWork(() =>
    media && project && !webClient
      ? {
          key: project.path,
          source: async () => {
            if (media.nativePath) return media.nativePath;
            if (media.blob) return stageMedia(media.blob);
            throw new Error(t('Please open a local audio or video file.'));
          },
          recordingUrl: media.url,
          duration,
          title: project.snapshot.name || media.name,
          remote: mobileApp,
          settings: globalSettings,
          doc: scoreDocument,
          canSync: isTauri(),
          wholeSong: () => {
            changeRange({ a: 0, b: duration }, 'both');
            setLooping(false);
          },
          onStems: (result) => {
            // The tracks belong to the song even when another passage is chosen meanwhile.
            if (isSongStems(result, duration)) {
              materialEditable.current = true;
              setSongStems(result);
            }
            stemMix.reset(result.stems.map((stem) => stem.id));
            acceptAnalysis(result);
          },
          onSync: changeRecordingSync,
          // Done while the wizard was already closed: say so.
          onEnd: (work) => {
            if (wizard) return;
            if (work.phase === 'failed') setMessage(work.error);
            else if (work.separated)
              setMessage(
                work.sync ? t('The tracks are here and the notes are synced.') : t('The tracks are here.'),
              );
          },
        }
      : null,
  );
  // The automatic score sync can also be measured in the console of the web view
  // (`await autoSync.run()`, see scoreAutoSync.ts).
  const autoSyncContext = useRef<AutoSyncContext | null>(null);
  useEffect(() => {
    autoSyncContext.current =
      scoreDocument && media && isTauri()
        ? {
            doc: scoreDocument,
            name: project?.path.split(/[\\/]/).slice(-2, -1)[0] || media.name,
            recordingUrl: media.url,
            song: songStems ?? analysis,
            duration: playerDuration,
            fileUrl: fileSrc,
            apply: changeRecordingSync,
          }
        : null;
  });
  useEffect(() => installAutoSyncConsole(() => autoSyncContext.current), []);
  // Band session, slave: the master's song is opened like a project chosen by hand.
  useEffect(() => {
    setProjectOpener(async (path) => {
      const before = projectsApplied.current;
      await selectProject(path);
      if (projectsApplied.current === before)
        throw new Error(t('The song could not be opened on this device.'));
    });
    return () => setProjectOpener(null);
  });
  // Band session, slave: each song from the master opens on this musician's own track.
  const followedSong = band.role === 'slave' && band.follow?.state === 'ready' ? band.follow.key : null;
  const scoreId = scoreDocument?.id;
  useEffect(() => {
    if (!followedSong || !scoreDocument) return;
    const mine = preferredTrack(scoreDocument.tracks, loadMyTrack());
    // Once per song and score: switching tracks by hand afterwards stays possible.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (mine !== null) setTrack(mine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followedSong, scoreId]);
  // Band session, master: every project opened here is shared with the band.
  const projectPath = project?.path;
  useEffect(() => {
    if (band.role === 'master' && projectPath) void shareProject(projectPath);
  }, [band.role, projectPath]);
  // A song of the running setlist opened by hand moves the setlist along.
  useEffect(() => {
    if (projectPath && band.role !== 'slave') followOpened(projectPath);
  }, [projectPath, band.role]);
  // Band session, master: the running setlist goes to every device so they load its songs ahead.
  useEffect(connectSetlists, []);
  useSetlistStudio({
    openPath: projectPath,
    open: (path) => void selectProject(path),
    onArrived: () => void refreshProjects(),
  });
  const setlists = useSetlists();
  const running = runningSetlist(setlists);
  const setlistPosition = (() => {
    if (band.role === 'slave' && band.setlist) {
      const index = band.setlist.songs.findIndex((song) => song.key === band.follow?.key);
      return index >= 0 ? `${t('Setlist')} ${index + 1}/${band.setlist.songs.length}` : undefined;
    }
    return running ? `${t('Setlist')} ${running.index + 1}/${running.setlist.songs.length}` : undefined;
  })();
  const setlistShare = running
    ? JSON.stringify([running.setlist.name, running.setlist.songs.flatMap((song) => song.path || [])])
    : '';
  useEffect(() => {
    if (band.role !== 'master') return;
    const [name, paths] = setlistShare ? (JSON.parse(setlistShare) as [string, string[]]) : ['', []];
    void shareSetlist(name, paths);
  }, [band.role, setlistShare]);

  // In the practice view the notes sit between the video and the waveform.
  const scoreCard = scoreDocument ? (
    <ScoreStudio
      projectPath={project?.path}
      externalContext="workspace"
      compact={practiceMode && (scoreFollowsLoop || phone)}
      phoneBar={phone && practiceMode}
      phonePrepare={phone && !practiceMode}
      audioOnly={media?.kind === 'audio'}
      semitones={semitones}
      key={`${scoreDocument.id}:${scoreVersion}`}
      active={area === 'studio' && !projectTransition.current}
      initialState={studioState}
      initialView={view === 'edit' ? 'notation' : view}
      onViewChange={setView}
      selectedTrack={track}
      onTrackChange={setTrack}
      onStateChange={setScoreState}
      onChange={commitScore}
      editRequest={editRequest}
      document={scoreDocument}
      media={player.ref}
      mediaTime={webFollowKey ? () => anchorPosition(webFollowKey) : undefined}
      position={player.position}
      isPlaying={player.isPlaying}
      mediaKey={media?.key || ''}
      a={a}
      b={b}
      onLoad={() => midiInput.current?.click()}
      onRemove={() => void removeScore()}
      locked={projectLocked}
      songDuration={duration}
      songBpm={songTempo.bpm}
      onSyncChange={(sync) => void changeRecordingSync(sync)}
      onSeekScore={(scoreTime) => seek(mediaTimeOf(scoreTime))}
      onKeysChange={webClient || band.role === 'slave' ? undefined : (keys) => void changeKeys(keys)}
      autoSyncSource={scoreAutoSource}
      onSeparateSong={separateSong}
      wizardNext={wizardNext}
    />
  ) : (
    <section className="instrument-card score-empty">
      <div className="instrument-toolbar">
        <strong>{t('Score')}</strong>
        <div className="score-empty-actions">
          <button
            className="button light"
            disabled={!media || restoring || !!projectBusy}
            title={t(
              'An empty guitar score with notation and tablature, matching the loop length and rhythm.',
            )}
            onClick={() => void startEmptyScore()}
          >
            {t('Start with an empty score')}
          </button>
          <button className="button subtle" onClick={() => midiInput.current?.click()}>
            {t('Load MIDI / Guitar Pro')}
          </button>
        </div>
      </div>
      <p className="analysis-hint score-description">
        {t(
          'Load a score file, start with an empty score, take tabs from the video or detect notes in the analysis. Detected notes are only used after you check them.',
        )}
      </p>
    </section>
  );

  const mediaError = () => {
    if (media)
      setMessage(
        t('This media format could not be opened. MP3/WAV and MP4 with H.264/AAC are good starting formats.'),
      );
  };

  const loopShift = (
    <LoopShift
      a={a}
      b={b}
      duration={duration}
      rhythm={rhythm}
      onMove={(range) => changeRange(range, 'both')}
    />
  );

  const editorSections: EditorSectionItem<EditorSection>[] = media
    ? [
        { id: 'loops' as const, label: t('Loops'), badge: loops.length ? String(loops.length) : undefined },
        {
          id: 'lyrics' as const,
          label: t('Lyrics'),
          badge: lyricsSummary.lines ? `${lyricsSummary.synced}/${lyricsSummary.lines}` : undefined,
        },
        { id: 'score' as const, label: t('Score'), badge: scoreDocument ? '✓' : undefined },
        {
          id: 'midi' as const,
          label: t('MIDI'),
          badge: midiSong?.tracks.length ? String(midiSong.tracks.length) : undefined,
        },
        { id: 'sound' as const, label: t('Sound') },
      ]
    : [];
  const editorSection = editorSections.some((item) => item.id === editorChoice)
    ? editorChoice
    : editorSections[0]?.id;
  /** In the editor only the page chosen in the sidebar is shown; without a recording, the score. */
  const showSection = (id: EditorSection) => !practiceMode && (media ? editorSection === id : id === 'score');
  /** The whole player belongs to the loops page; the others get a narrow bar. */
  const editorPlayer = media && !practiceMode && editorSection ? playerOnPage(editorSection) : 'full';
  const compactPlayer = editorPlayer === 'bar';
  /** A, B, L, Z and recording work where the loops are made: the loops page and the practice view. */
  const loopKeys = editorPlayer === 'full';
  const selectedStem =
    analysis && scoreDocument
      ? stemForScoreTrack(scoreDocument, analysis, track)
      : noteSource === 'analysis'
        ? track
        : null;
  /** The full screen notes carry the side panel themselves, so there is only one of it. */
  const notesFullScreen = (instrumentView || (gamesShown && games === 'lane')) && !!media && !!scoreDocument;
  const phonePractice = phone && practiceMode && !!media;
  /** Preparing on a phone: its own header, the pages as a bar, playback at the bottom. */
  const phonePrepare = phone && !practiceMode && !!media && area === 'studio';
  /** A song open on a PC: the sidebar shrinks to a bar of symbols. */
  const slimNav = area === 'studio' && !!media && !phone;
  /** Preparing a song: the editor's own look (workbench) and its tool rail. */
  const editorMode = area === 'studio' && !!media && !practiceMode && !webClient;
  const sectionIcon = (id: EditorSection) =>
    id === 'loops' ? (
      <Repeat2 size={20} aria-hidden="true" />
    ) : id === 'lyrics' ? (
      <ScrollText size={20} aria-hidden="true" />
    ) : id === 'score' ? (
      <Music size={20} aria-hidden="true" />
    ) : (
      <SlidersHorizontal size={20} aria-hidden="true" />
    );
  const backToSongLink =
    returnTo && media ? { label: project?.snapshot.name || media.name, onBack: backToSong } : undefined;
  const phoneMiniBar = (extra?: React.ReactNode) => (
    <PhoneMiniBar
      playing={playing}
      ready={!!duration}
      onPlayPause={() => void playPause()}
      onBack={() => seek(clock.get() - 5)}
      onForward={() => seek(clock.get() + 5)}
      time={<PlaybackTime clock={clock} duration={duration} />}
    >
      {extra}
    </PhoneMiniBar>
  );
  function openSheet(tab: 'practice' | 'mix' | 'record' | null) {
    if (tab) setSheetRequest({ tab, at: Date.now() });
    setSheetOpen(true);
  }
  // The phone's full screen button holds only the full screen views; the tuner sits in "More".
  const phoneFullScreen =
    phonePractice && media
      ? [
          ...(scoreDocument
            ? [
                {
                  icon: <Guitar size={22} />,
                  label: t('Full screen notes'),
                  hint: t('Your track over the whole screen, page by page, following playback.'),
                  onClick: () => setInstrumentView(true),
                },
                {
                  icon: <Gamepad2 size={22} />,
                  label: t('Games'),
                  hint: t('Note lane, guitar flight and jump game with your loops and solos.'),
                  onClick: openGames,
                },
              ]
            : []),
          ...(lyricsSummary.lines > 0
            ? [
                {
                  icon: <MicVocal size={22} />,
                  label: t('Karaoke full screen'),
                  hint: t('The lyrics over the whole screen, karaoke style, following playback.'),
                  onClick: () => setKaraoke(true),
                },
                {
                  icon: <ScrollText size={22} />,
                  label: t('Lyrics full screen'),
                  hint: t('The whole lyrics over the screen, with chords, following playback.'),
                  onClick: () => setLyricsView(true),
                },
              ]
            : []),
        ]
      : [];
  const sidePanel = media ? (
    <SidePanel
      open={phone ? sheetOpen : sideOpen}
      onOpen={phone ? setSheetOpen : setSideOpen}
      variant={phone ? 'sheet' : 'side'}
      request={sheetRequest}
      takes={
        phone && takes.recordable ? (
          <TakeBar takes={takes} looped={looping && loopValid} countIn={takes.countIn} />
        ) : undefined
      }
      speed={speed}
      practice={
        <>
          {phone && <TempoPresets speed={speed} onSpeed={(value) => !masterControls() && setSpeed(value)} />}
          <PracticeControls
            speed={speed}
            onSpeed={(value) => !masterControls() && setSpeed(value)}
            trainer={trainer}
            passes={trainerPasses}
            loopValid={loopValid}
            onTrainer={changeTrainer}
            engineEnabled={engineEnabled}
            engine={player.engineStatus}
            semitones={semitones}
            cents={cents}
            onCents={setCents}
            onEngineEnabled={webClient ? changeEngineEnabled : undefined}
            onSemitones={setSemitones}
            countIn={countIn}
            bpm={rhythm.bpm}
            beatsPerBar={rhythm.beatsPerBar}
            counting={counting}
            onCountIn={setCountIn}
          />
        </>
      }
      sound={
        nativeAudio ? (
          <SoundPanel
            sound={sound}
            loopSound={selectedLoop?.sound}
            loopName={selectedLoop?.name ?? null}
            onChoose={chooseSound}
            onScene={chooseScene}
            onEdit={() => setArea('sound')}
            onSetUpInput={() => {
              settingsOpenAt('recording');
              setPracticeMode(false);
              showSettings();
            }}
          />
        ) : undefined
      }
      mixer={
        analysis ? (
          <>
            <StemMixer
              result={analysis}
              selected={selectedStem}
              mixing={stemMix.mixing}
              levels={stemMix.levels}
              onMix={stemMix.setMixing}
              onSelect={(id) => showStem(analysis, id)}
              onChange={stemMix.change}
              onReset={() => stemMix.reset(analysis.stems.map((stem) => stem.id))}
              selectionChanged={a !== analysis.start || Math.abs((b ?? 0) - analysis.end) > 0.05}
            />
            <TakeMixer takes={takes} />
            <JamMixer />
          </>
        ) : takes.take || jamSession != null ? (
          <>
            <TakeMixer takes={takes} />
            <JamMixer />
          </>
        ) : undefined
      }
      mixerHint={
        practiceMode
          ? t('No separated tracks yet. Separate them while preparing, under “Pick out instruments”.')
          : t('No separated tracks yet. Separate them under “Pick out instruments”.')
      }
      result={analysis}
      levels={stemMix.levels}
      mixing={stemMix.mixing}
      onChange={stemMix.change}
    />
  ) : null;
  /** The notes over the whole screen; with `lane` as the note lane of the games, `track` being a solo's. */
  const notesView = (onClose: () => void, lane?: { track: number | null }) =>
    media &&
    scoreDocument && (
      <InstrumentView
        doc={scoreDocument}
        lane={!!lane}
        track={lane?.track ?? (scoreDocument.tracks.some((item) => item.id === track) ? track : -1)}
        clock={clock}
        toScore={scoreTimeOf}
        chordEvents={chords}
        semitones={semitones}
        onSeekTo={seek}
        toMedia={mediaTimeOf}
        title={project?.snapshot.name || media.name}
        subtitle={setlistPosition}
        lyrics={lyricLines}
        duration={duration}
        onTrack={lane && lane.track !== null ? undefined : setTrack}
        playing={playing}
        onPlayPause={() => void playPause()}
        onSongStart={toSongStart}
        onSeek={(delta) => seek(clock.get() + delta)}
        looping={looping}
        onLoop={loopValid ? () => !masterControls() && setLooping(!looping) : undefined}
        side={sidePanel}
        onClose={onClose}
      />
    );
  return (
    <div
      className={`app ${mobileApp ? 'android-preview' : ''} ${practiceMode ? 'focus-mode' : ''} ${editorMode ? 'editor-mode' : ''} ${slimNav ? 'slim-nav' : ''} ${phone ? 'phone' : ''} ${phonePrepare ? 'phone-prepare' : ''} ${landscape ? 'phone-landscape' : ''} ${iosDevice ? 'ios' : ''}`}
      onDragOver={(event) => {
        event.preventDefault();
        if (area !== 'studio') return;
        setDragging(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        if (area !== 'studio') return;
        setDragging(false);
        const file = event.dataTransfer.files[0];
        if (file) void loadFile(file);
      }}
    >
      <input
        ref={mediaInput}
        type="file"
        accept={fileAccept('audio/*,video/*,.mid,.midi,.gp3,.gp4,.gp5,.gpx,.gp')}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void loadFile(file);
          event.target.value = '';
        }}
      />
      <input
        ref={midiInput}
        type="file"
        accept={fileAccept('.mid,.midi,.gp3,.gp4,.gp5,.gpx,.gp')}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void loadMidi(file);
          event.target.value = '';
        }}
      />
      <BandBar onOpen={webClient ? () => setWebBandOpen(true) : () => showConnect('band')} />
      {!webClient && <JamBar onOpen={() => showConnect('jam')} />}
      {webClient && webBandOpen && <WebBandPanel onClose={() => setWebBandOpen(false)} />}
      {wizard && !webClient && (
        <ProjectWizard
          key={wizard.id}
          start={wizard}
          busy={projectBusy}
          error={projectError}
          onCreate={newProject}
          onReplace={async (recording) => !!project && changeRecording(project.path, recording)}
          lyrics={lyrics}
          onLyrics={setLyrics}
          recordingName={media?.name ?? ''}
          recordingLength={duration}
          canAutoSync={isTauri()}
          canSeparate={!!separateSong}
          work={wizardWork.work}
          onWork={(withTracks) => void wizardWork.start(withTracks)}
          onWithoutTracks={wizardWork.withoutTracks}
          score={scoreDocument ? { bars: scoreBars(scoreDocument), duration: scoreDocument.duration } : null}
          onScoreFile={loadMidi}
          onFinish={finishWizard}
          onClose={() => {
            setWizard(null);
            setProjectError('');
          }}
        />
      )}
      {lyricsView && media && (
        <LyricsView
          lyrics={lyricLines}
          clock={clock}
          duration={duration}
          title={project?.snapshot.name || media.name}
          chords={chords}
          toScore={scoreTimeOf}
          toMedia={mediaTimeOf}
          bars={chartBarTimes}
          scoreDuration={scoreDocument?.duration ?? 0}
          beatsPerBar={scoreDocument?.meter?.numerator ?? 4}
          semitones={semitones}
          onSeek={seek}
          playing={playing}
          onPlayPause={() => void playPause()}
          onSongStart={toSongStart}
          onSkip={(delta) => seek(clock.get() + delta)}
          looping={looping}
          onLoop={loopValid ? () => !masterControls() && setLooping(!looping) : undefined}
          onClose={closeLyricsView}
        />
      )}
      {karaoke && media && (
        <KaraokeView
          lyrics={lyricLines}
          melody={lyricMelody}
          clock={clock}
          duration={duration}
          title={media.name}
          bpm={songTempo.bpm}
          loop={a !== null && b !== null ? { a, b } : null}
          onPlayPause={() => void playPause()}
          playing={playing}
          onSongStart={toSongStart}
          onSkip={(delta) => seek(clock.get() + delta)}
          looping={looping}
          onLoop={loopValid ? () => !masterControls() && setLooping(!looping) : undefined}
          onClose={closeKaraoke}
        />
      )}
      {instrumentView && !gamesShown && notesFullScreen && notesView(closeInstrumentView)}
      <nav className="area-mobile" aria-label={t('Work area')}>
        <button className={area === 'projects' ? 'active' : ''} onClick={showProjects}>
          <FolderOpen size={20} aria-hidden="true" />
          <span>{t('Projects')}</span>
        </button>
        <button className={area === 'studio' ? 'active' : ''} onClick={() => setArea('studio')}>
          <Music size={20} aria-hidden="true" />
          <span>{phone ? t('Practice') : t('Editor')}</span>
        </button>
        {!webClient && (
          <>
            {isTauri() && (
              <button className={area === 'sound' ? 'active' : ''} onClick={() => setArea('sound')}>
                <SlidersHorizontal size={20} aria-hidden="true" />
                <span>{t('Sound')}</span>
              </button>
            )}
            <button
              className={area === 'tools' ? 'active' : ''}
              onClick={() => {
                player.pause();
                setArea('tools');
              }}
            >
              <Wrench size={20} aria-hidden="true" />
              <span>{t('Tools')}</span>
            </button>
            <button className={area === 'connect' ? 'active' : ''} onClick={() => showConnect()}>
              <Link2 size={20} aria-hidden="true" />
              <span>{t('Connect')}</span>
            </button>
            <button className={area === 'settings' ? 'active' : ''} onClick={showSettings}>
              <Settings size={20} aria-hidden="true" />
              <span>{t('Settings')}</span>
            </button>
          </>
        )}
      </nav>
      <Sidebar
        area={area}
        loops={loops}
        selectedLoopId={selectedLoopId}
        onProjects={showProjects}
        onStudio={() => setArea('studio')}
        onTools={() => {
          player.pause();
          setDragging(false);
          setArea('tools');
        }}
        onSound={isTauri() ? () => setArea('sound') : undefined}
        onSettings={showSettings}
        onConnect={webClient ? undefined : () => showConnect()}
        connected={connected}
        slim={slimNav}
        onChooseLoop={(loop) => void chooseLoop(loop)}
        onDeleteLoop={deleteLoop}
        canDelete={(id) => !projectLocked && !(webClient && project && webMasterLoop(project.path, id))}
        onHelp={() => setHelp(true)}
        sections={webClient ? [] : editorSections}
        section={editorSection}
        onSection={chooseEditorSection}
      />
      {area === 'projects' && webClient && (
        <WebProjectHome
          projects={recentProjects}
          busy={!ready ? t('Loading projects …') : projectBusy || (restoring ? t('Restoring notes …') : '')}
          error={projectError}
          openPath={project?.path}
          onOpen={(path) => void selectProject(path)}
          onRefresh={() => void refreshProjects()}
          onBand={() => setWebBandOpen(true)}
        />
      )}
      {area === 'projects' && !webClient && (
        <ProjectHome
          projects={recentProjects}
          legacy={store.current}
          busy={
            !ready
              ? t('Loading projects …')
              : projectBusy ||
                (savingLoop
                  ? t('Saving the loop …')
                  : busy
                    ? t('Loading the score file …')
                    : restoring
                      ? t('Restoring notes …')
                      : '')
          }
          error={projectError}
          current={currentRecording}
          onOpen={(path) => void selectProject(path)}
          onNewProject={openWizard}
          onHomeService={() => showConnect('home')}
          onRefresh={() => void refreshProjects()}
          openPath={project?.path}
          onForget={(paths) => void forgetFromList(paths)}
          onDelete={(path) => void removeProject(path)}
          onReplace={(path, recording) => void changeRecording(path, recording)}
          onLock={(path, locked) => void changeLock(path, locked)}
        />
      )}
      {area === 'settings' &&
        (globalSettingsReady || globalSettingsError ? (
          <GlobalSettingsPanel
            settings={globalSettings}
            loadError={globalSettingsError}
            back={backToSongLink}
            midi={
              <MidiSettings
                prefs={midiPrefs}
                onPrefs={changeMidiPrefs}
                status={midi.status}
                devices={midi.devices}
                backend={midi.backend}
                error={midi.error}
                raw={midi.raw}
                learning={midiLearn}
                onLearn={setMidiLearn}
                last={midiLast}
              />
            }
            midiOutputs={
              <MidiOutputSettings
                prefs={midiOutPrefs}
                onPrefs={changeMidiOutPrefs}
                used={midiSong?.tracks.map((x) => x.output).filter(Boolean) ?? []}
              />
            }
            audio={(part) => (
              <AudioSettingsPanel
                part={part}
                engineEnabled={engineEnabled}
                onEngineEnabled={changeEngineEnabled}
                settings={audioSettings}
                onChange={changeAudioSettings}
              />
            )}
            onSave={async (settings) => {
              await saveGlobalSettings(settings);
              setGlobalSettings(settings);
              setGlobalSettingsReady(true);
              setGlobalSettingsError('');
            }}
          />
        ) : (
          <main>
            <div className="workspace">
              <p role="status">{t('Loading settings …')}</p>
            </div>
          </main>
        ))}
      <main className="studio-main" style={{ display: area === 'studio' ? undefined : 'none' }}>
        {(phonePractice || phonePrepare) && media && (
          <PhoneHeader
            title={project?.snapshot.name || media.name}
            locked={projectLocked}
            meta={[
              phonePrepare ? t('Preparing') : '',
              media.demo ? t('Demo') : media.kind === 'video' ? t('Video') : t('Audio'),
              duration ? formatTime(duration) : '',
              phonePrepare ? '' : (selectedLoop?.name ?? ''),
            ]
              .filter(Boolean)
              .join(' · ')}
            onBack={phonePrepare ? () => setPracticeMode(true) : showProjects}
            backLabel={phonePrepare ? t('Practice') : undefined}
            onFullScreen={
              phonePractice && (scoreDocument || lyricsSummary.lines > 0)
                ? () => setPhoneMenu('full')
                : undefined
            }
            onMenu={() => setPhoneMenu('menu')}
            extra={isTauri() && !webClient ? <MasterButton onError={setMessage} /> : undefined}
          />
        )}
        <PhoneMenu
          open={phoneMenu !== null}
          onClose={() => setPhoneMenu(null)}
          groups={
            phoneMenu === 'full'
              ? [{ title: t('Full screen'), items: phoneFullScreen }]
              : [
                  {
                    items: [
                      ...(tunerAvailable
                        ? [
                            {
                              icon: <TuningForkIcon size={22} />,
                              label: t('Tuner'),
                              hint: t('Tune your guitar; the input is heard dry, before the effect chain.'),
                              onClick: () => setTunerOpen(true),
                            },
                          ]
                        : []),
                      // Sound and settings out of the song; their page leads back to it.
                      ...(!webClient && isTauri()
                        ? [
                            {
                              icon: <SlidersHorizontal size={22} />,
                              label: t('Sound'),
                              hint: t('Edit the effect chain of this loop'),
                              onClick: () => openFromSong('sound'),
                            },
                          ]
                        : []),
                      ...(!webClient
                        ? [
                            {
                              icon: <Settings size={22} />,
                              label: t('Settings'),
                              hint: t('Audio, MIDI and analysis'),
                              onClick: () => openFromSong('settings'),
                            },
                          ]
                        : []),
                    ],
                  },
                  // Things one does with other devices, each opening its card under Connect.
                  {
                    title: t('Connect'),
                    items: webClient
                      ? []
                      : [
                          {
                            icon: <RadioTower size={22} />,
                            label: t('Band session'),
                            hint:
                              band.role === 'master'
                                ? t('Running as master')
                                : band.role === 'slave'
                                  ? t('Following a master')
                                  : t('All tablets in the rehearsal room play along'),
                            onClick: () => openFromSong('band'),
                          },
                          ...(isTauri()
                            ? [
                                {
                                  icon: <Users size={22} />,
                                  label: t('Jam over the network'),
                                  hint:
                                    jamSession != null ? t('Running') : t('Play together over the internet'),
                                  onClick: () => openFromSong('jam'),
                                },
                                {
                                  icon: <Monitor size={22} />,
                                  label: mobileApp ? t('Connect to PC') : t('PC home service'),
                                  hint: t('Heavy work on the PC, projects in sync'),
                                  onClick: () => openFromSong('home'),
                                },
                              ]
                            : []),
                          {
                            icon: <Globe size={22} />,
                            label: t('Practise in a browser'),
                            hint: t('Other devices practise without the app'),
                            onClick: () => openFromSong('web'),
                          },
                        ],
                  },
                  {
                    // A browser only practises: preparing and opening files happen on the master.
                    items: webClient
                      ? [
                          {
                            icon: <Users size={22} />,
                            label: t('Band session'),
                            hint: t('Follow the master with this browser'),
                            onClick: () => setWebBandOpen(true),
                          },
                        ]
                      : [
                          ...(phonePrepare
                            ? []
                            : [
                                {
                                  icon: projectLocked ? <Lock size={22} /> : <Pencil size={22} />,
                                  label: t('Prepare'),
                                  hint: projectLocked ? t('Locked') : t('Loops, lyrics, score and sound'),
                                  onClick: prepare,
                                },
                              ]),
                          ...(project
                            ? [
                                {
                                  icon: projectLocked ? <LockOpen size={22} /> : <Lock size={22} />,
                                  label: projectLocked ? t('Unlock') : t('Lock'),
                                  hint: projectLocked
                                    ? t('Allow preparing again')
                                    : t('Only practise, change nothing'),
                                  onClick: () => void changeLock(project.path, !projectLocked),
                                },
                              ]
                            : []),
                        ],
                  },
                ]
          }
        />
        <header className="studio-header" hidden={phonePractice || phonePrepare}>
          <div className="studio-title">
            <h1>
              {project?.snapshot.name || media?.name || t('Editor')}
              {projectLocked && <Lock className="lock-mark" size={16} role="img" aria-label={t('Locked')} />}
            </h1>
            <span className="studio-meta">
              {[
                project && media?.name !== project.snapshot.name ? media?.name : '',
                media?.demo
                  ? t('Demo')
                  : media
                    ? media.kind === 'video'
                      ? t('Video')
                      : media.midiOnly
                        ? t('Note synthesis')
                        : t('Audio')
                    : t('Open a recording or load the demo.'),
                duration ? formatTime(duration) : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {media && !practiceMode && (
              <TempoBadge
                rhythm={rhythm}
                speed={speed}
                loopName={selectedLoop?.name}
                open={tempoOpen}
                onToggle={() => setTempoOpen((value) => !value)}
              />
            )}
          </div>
          <div className="header-actions">
            {project && (
              <span className="save-state" role="status" title={project.path}>
                {projectSaveState}
              </span>
            )}
            {project && !webClient && (
              <button className="button subtle" onClick={() => setSaveAttempt((v) => v + 1)}>
                {t('Save now')}
              </button>
            )}
            {!project && media && (
              <button
                className="button subtle"
                onClick={() => {
                  showProjects();
                  openWizard({ current: currentRecording });
                }}
              >
                {t('Save as project')}
              </button>
            )}
            <MasterButton onError={setMessage} />
            {media && !!midiSong?.tracks.length && midiOutputPossible && (
              <MidiIndicator
                song={midiSong}
                state={midiTracks}
                onSong={setMidiSong}
                onSettings={() => {
                  settingsOpenAt('midi');
                  showSettings();
                }}
              />
            )}
            {tunerAvailable && !phone && (
              <button
                className="button subtle focus-keep"
                title={t('Tuner')}
                aria-label={t('Tuner')}
                onClick={() => setTunerOpen(true)}
              >
                <TuningForkIcon size={18} />
              </button>
            )}
            {practiceMode && media && lyricsSummary.lines > 0 && (
              <button
                className="button subtle focus-keep"
                title={t('The lyrics over the whole screen, karaoke style, following playback.')}
                onClick={() => setKaraoke(true)}
              >
                <MicVocal size={16} /> {t('Karaoke full screen')}
              </button>
            )}
            {practiceMode && media && lyricsSummary.lines > 0 && (
              <button
                className="button subtle focus-keep"
                title={t('The whole lyrics over the screen, with chords, following playback.')}
                onClick={() => setLyricsView(true)}
              >
                <ScrollText size={16} /> {t('Lyrics full screen')}
              </button>
            )}
            {practiceMode && media && scoreDocument && (
              <button
                className="button subtle focus-keep"
                title={t('Your track over the whole screen, page by page, following playback.')}
                onClick={() => setInstrumentView(true)}
              >
                <Guitar size={16} /> {t('Full screen notes')}
              </button>
            )}
            {practiceMode && media && scoreDocument && (
              <button
                className="button subtle focus-keep"
                title={t('Note lane, guitar flight and jump game with your loops and solos.')}
                onClick={openGames}
              >
                <Gamepad2 size={16} /> {t('Games')}
              </button>
            )}
            {!media && (
              <button className="button subtle" onClick={loadDemo}>
                <Headphones size={16} /> {t('Load demo')}
              </button>
            )}
            {isTauri() && !project && (
              <button
                className="button subtle"
                title={t('Open a video or song from your Jellyfin server')}
                onClick={() => setJellyfinOpen(true)}
              >
                <Server size={16} /> Jellyfin
              </button>
            )}
            {!media && (
              <button className="button light" onClick={() => void chooseMedia()}>
                <Plus size={16} /> {t('Open file')}
              </button>
            )}
            {project && !webClient && (
              <button
                className={`button subtle lock-button focus-keep ${projectLocked ? 'on' : ''}`}
                aria-pressed={projectLocked}
                aria-label={t('Lock project')}
                title={
                  projectLocked
                    ? t('Unlock: allow preparing again')
                    : t('Lock: only practise, change nothing')
                }
                disabled={restoring || !!projectBusy}
                onClick={() => void changeLock(project.path, !projectLocked)}
              >
                {projectLocked ? <Lock size={18} /> : <LockOpen size={18} />}
              </button>
            )}
            {/* Always the last item, so it sits at the same place in both modes. */}
            {media && !webClient && (
              <div className="mode-switch focus-keep" role="group" aria-label={t('Mode')}>
                <button
                  className={`practice ${practiceMode ? 'on' : ''}`}
                  aria-pressed={practiceMode}
                  title={t('Video, notes and the essential controls only (F)')}
                  onClick={() => setPracticeMode(true)}
                >
                  <Guitar size={15} aria-hidden="true" /> {t('Practise')}
                </button>
                <button
                  className={`prepare ${practiceMode ? '' : 'on'}`}
                  aria-pressed={!practiceMode}
                  title={t('Back to preparing (Esc)')}
                  onClick={prepare}
                >
                  {projectLocked ? (
                    <Lock size={15} aria-hidden="true" />
                  ) : (
                    <Pencil size={15} aria-hidden="true" />
                  )}{' '}
                  {t('Prepare')}
                </button>
              </div>
            )}
          </div>
        </header>
        <div className={`workspace ${practiceMode ? 'practice-session' : ''}`}>
          {editorMode && !phone && editorSections.length > 1 && (
            <div className="tool-rail-wrap">
              <nav className="tool-rail" role="tablist" aria-label={t('Editor sections')}>
                {editorSections.map((item) => (
                  <button
                    key={item.id}
                    role="tab"
                    aria-selected={item.id === editorSection}
                    title={item.label}
                    onClick={() => chooseEditorSection(item.id)}
                  >
                    {sectionIcon(item.id)}
                    <span>{item.label}</span>
                  </button>
                ))}
              </nav>
            </div>
          )}
          {tempoOpen && media && !practiceMode && (
            <TempoPanel
              song={songTempo}
              onSong={changeSongTempo}
              loop={selectedLoop}
              onLoopRhythm={setLoopRhythm}
              rhythm={rhythm}
              a={a}
              b={b}
              valid={validLoop(a, b, duration)}
              source={media.nativePath}
              blob={media.blob}
              onFitBars={() => fitToBars(rhythm, true)}
              onMove={(delta) => changeRange(moveRange({ a, b }, delta, duration), 'both')}
              onClose={() => setTempoOpen(false)}
            />
          )}
          {message && (
            <div className="notice toast" role="alert">
              <span>{message}</span>
              <button title={t('Close notice')} onClick={() => setMessage('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {replaced && !message && media && (
            <div className="notice toast replaced-notice" role="status">
              <span>
                {scoreDocument || lyrics.trim()
                  ? t('Recording replaced. Notes and lyrics may be shifted against the new recording.')
                  : t('Recording replaced.')}
                <span className="replaced-actions">
                  {(scoreDocument || lyrics.trim()) && (
                    <button
                      onClick={() => {
                        setReplaced(false);
                        setPracticeMode(false);
                        chooseEditorSection(scoreDocument ? 'score' : 'lyrics');
                      }}
                    >
                      {t('Sync again')}
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setReplaced(false);
                      showProjects();
                    }}
                  >
                    {t('Undo in the ⋯ menu')}
                  </button>
                </span>
              </span>
              <button title={t('Close notice')} onClick={() => setReplaced(false)}>
                <X size={16} />
              </button>
            </div>
          )}
          <SetlistBar busy={!!projectBusy || restoring} />
          {media && !practiceMode && editorSections.length > 1 && (
            <div className="editor-tabs" role="tablist" aria-label={t('Editor sections')}>
              {editorSections.map((item) => (
                <button
                  key={item.id}
                  role="tab"
                  aria-selected={item.id === editorSection}
                  onClick={() => chooseEditorSection(item.id)}
                >
                  {phone && sectionIcon(item.id)}
                  <span>{item.label}</span>
                  {phone && item.badge && item.badge.length <= 2 && (
                    <span className="tab-badge">{item.badge}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          {/* Hidden, not removed: the one video element keeps playing state and position across pages. */}
          <section
            className={compactPlayer ? 'player-card compact-player' : 'player-card'}
            hidden={phonePrepare && compactPlayer}
          >
            <div
              className={`media-stage ${media?.kind === 'video' ? 'video-mode' : media ? 'audio-mode' : 'empty-mode'}`}
            >
              <video
                key={`${sourceVersion}:${player.elementKey}`}
                {...player.mediaProps}
                src={media?.url}
                playsInline
                preload="metadata"
                onError={mediaError}
              />
              {media?.kind === 'video' && !compactPlayer && (
                <LyricsOverlay lines={timedLyrics} clock={clock} display={lyricsDisplay} placement="video" />
              )}
              {!media && (
                <div className="empty-stage">
                  <EmptyStageIllustration />
                  <h2>{t('Open your music')}</h2>
                  <p>{t('Analyse a passage or load MIDI / Guitar Pro alongside.')}</p>
                  <div>
                    <button className="button light" onClick={() => void chooseMedia()}>
                      <Plus size={16} /> {t('Open file')}
                    </button>
                    <button className="button subtle" onClick={loadDemo}>
                      <Headphones size={16} /> {t('Load demo')}
                    </button>
                  </div>
                </div>
              )}
            </div>
            {media?.kind === 'audio' && !compactPlayer && (
              <LyricsOverlay
                lines={timedLyrics}
                clock={clock}
                display={lyricsDisplay}
                // On the phone, without a picture or notes, the lyrics take the free height.
                placement={phonePractice && !(practiceMode && scoreDocument) ? 'panel' : 'band'}
              />
            )}
            {practiceMode && scoreDocument && scoreCard}
            <Timeline
              key={sourceVersion}
              peaks={peaks}
              duration={duration}
              clock={clock}
              a={a}
              b={b}
              looping={looping}
              waveState={waveState}
              disabled={restoring || !!projectBusy}
              loops={loops}
              selectedLoopId={selectedLoopId}
              onChooseLoop={(loop) => void chooseLoop(loop)}
              marks={soloMarks}
              onSeek={seek}
              onSongStart={toSongStart}
              rhythm={rhythm}
              snap={songTempo.snap}
              onRange={changeRange}
              zoomRequest={zoomRequest}
              practice={practiceMode}
              compact={phonePractice || phonePrepare}
            />
            {phonePrepare && loopShift}
            {phonePractice && (
              <LoopChips
                loops={loops}
                selectedId={selectedLoopId}
                disabled={restoring || !!projectBusy}
                onChoose={(loop) => void chooseLoop(loop)}
                canSave={loopValid && !selectedLoop && !savingLoop && !projectLocked}
                onSave={(name) => saveLoop({ start: a!, end: b!, name })}
              />
            )}
            {(phonePractice || phonePrepare) && (
              <PhoneDock
                transportOnly={phonePrepare}
                playing={playing}
                ready={!!duration}
                onPlayPause={() => void playPause()}
                onBack={() => seek(clock.get() - 5)}
                onForward={() => seek(clock.get() + 5)}
                onA={markA}
                onB={markB}
                aSet={a !== null}
                bSet={b !== null}
                looping={looping}
                loopValid={loopValid}
                onLoop={() => !masterControls() && setLooping(!looping)}
                speed={speed}
                onPractice={() => openSheet('practice')}
                recordable={takes.recordable}
                recording={!!takes.recording}
                onRecord={() => void toggleRecording()}
                onMix={() => openSheet(null)}
                compact={landscape && !phonePrepare}
                lead={
                  landscape ? (
                    <>
                      <button
                        className="phone-icon song-start"
                        title={t('To the song start (Home)')}
                        aria-label={t('To the song start (Home)')}
                        disabled={!duration}
                        onClick={toSongStart}
                      >
                        <ChevronFirst size={20} />
                      </button>
                      <PlaybackTime clock={clock} duration={duration} />
                    </>
                  ) : undefined
                }
              />
            )}
            <div className="transport" hidden={phonePractice || phonePrepare}>
              <div className="playback">
                <button
                  className="icon-button"
                  title={t('To the song start (Home)')}
                  aria-label={t('To the song start (Home)')}
                  disabled={!duration}
                  onClick={toSongStart}
                >
                  <ChevronFirst size={18} />
                </button>
                <button
                  className="icon-button"
                  title={t('Back 5 seconds (←)')}
                  onClick={() => seek(clock.get() - 5)}
                >
                  <ArrowLeft size={18} />
                  <small>5</small>
                </button>
                <button
                  className="play-button"
                  title={playing ? t('Pause (space)') : t('Play (space)')}
                  disabled={!duration}
                  onClick={() => void playPause()}
                >
                  {playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
                </button>
                <button
                  className="icon-button"
                  title={t('Forward 5 seconds (→)')}
                  onClick={() => seek(clock.get() + 5)}
                >
                  <small>5</small>
                  <ArrowRight size={18} />
                </button>
                <PlaybackTime clock={clock} duration={duration} />
                <span className="transport-divider" />
                <button
                  className={`icon-button ${looping ? 'selected' : ''}`}
                  title={t('Toggle loop (L)')}
                  disabled={!loopValid}
                  onClick={() => !masterControls() && setLooping(!looping)}
                >
                  <Repeat2 size={20} />
                </button>
                {practiceMode && (
                  <LoopPicker
                    loops={loops}
                    selectedId={selectedLoopId}
                    disabled={restoring || !!projectBusy}
                    onChoose={(loop) => void chooseLoop(loop)}
                  />
                )}
                {takes.recordable && (
                  <button
                    className={`icon-button record-button ${takes.recording ? 'recording' : ''}`}
                    title={takes.recording ? t('Stop recording (R)') : t('Record a take (R)')}
                    aria-pressed={!!takes.recording}
                    onClick={() => void toggleRecording()}
                  >
                    <Circle size={18} fill="currentColor" />
                  </button>
                )}
              </div>
              <div className="volume">
                <Volume2 size={18} />
                <input
                  type="range"
                  aria-label={t('Volume')}
                  min="0"
                  max="1"
                  step="0.01"
                  value={volume}
                  onChange={(event) => setVolume(+event.target.value)}
                />
              </div>
            </div>
            <div className="loop-bar" hidden={phonePractice || phonePrepare}>
              <span className="loop-label">
                <Repeat2 size={15} /> {t('Loop passage')}
              </span>
              <button
                className={`marker-button ${a !== null ? 'set' : ''}`}
                onClick={markA}
                disabled={!duration}
              >
                <kbd>A</kbd> {a !== null ? formatTime(a) : t('Set start')}
              </button>
              <span className="muted">→</span>
              <button
                className={`marker-button ${b !== null ? 'set' : ''}`}
                onClick={markB}
                disabled={!duration}
              >
                <kbd>B</kbd> {b !== null ? formatTime(b) : t('Set end')}
              </button>
              <button
                className="icon-button"
                title={t('Reset loop')}
                disabled={a === null && b === null}
                onClick={() => {
                  if (masterControls()) return;
                  setA(null);
                  setB(null);
                  setLooping(false);
                }}
              >
                <X size={15} />
              </button>
              {loopShift}
              <div className="save-loop" hidden={projectLocked}>
                <input
                  aria-label={t('Loop name')}
                  placeholder={t('Name the passage …')}
                  maxLength={100}
                  value={loopName}
                  onChange={(event) => setLoopName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') saveLoop();
                  }}
                />
                <button
                  className="button subtle small"
                  disabled={!loopValid || savingLoop}
                  title={selectedLoop ? t('Changes to the chosen loop are saved automatically.') : undefined}
                  onClick={() => void saveLoop()}
                >
                  <Save size={14} /> {selectedLoop ? t('Save as new loop') : t('Save')}
                </button>
              </div>
            </div>
            {takes.recordable && !phonePractice && !phonePrepare && !compactPlayer && (
              <TakeBar takes={takes} looped={looping && loopValid} countIn={takes.countIn} />
            )}
          </section>
          {editorMode && !phone && editorSection === 'loops' && (
            <Fold
              id="loops"
              fixed
              className="loops-fold"
              title={t('Saved loops')}
              meta={t('Changes are saved automatically')}
            >
              <LoopList
                loops={loops}
                selectedId={selectedLoopId}
                disabled={restoring || !!projectBusy}
                canDelete={() => true}
                summary={(loop) => practiceSummary(loop.practice)}
                onChoose={(loop) => void chooseLoop(loop)}
                onRename={(id, name) =>
                  setLoops((old) => old.map((loop) => (loop.id === id ? { ...loop, name } : loop)))
                }
                onDelete={deleteLoop}
                onRestore={restoreLoop}
              />
            </Fold>
          )}
          {phonePrepare && editorPlayer === 'full' && (
            <PhoneLoopList
              loops={loops}
              selectedId={selectedLoopId}
              disabled={restoring || !!projectBusy}
              canSave={loopValid && !savingLoop}
              canDelete={(id) => !(webClient && project && webMasterLoop(project.path, id))}
              summary={(loop) => practiceSummary(loop.practice)}
              onChoose={(loop) => void chooseLoop(loop)}
              onRename={(id, name) =>
                setLoops((old) => old.map((loop) => (loop.id === id ? { ...loop, name } : loop)))
              }
              onDelete={deleteLoop}
              onSave={(name) => saveLoop({ start: a!, end: b!, name })}
            />
          )}
          {/* The lyrics page brings its own bar, with the button for setting times. */}
          {phonePrepare && compactPlayer && editorSection !== 'lyrics' && (
            <div className="phone-bottom">{phoneMiniBar()}</div>
          )}
          {media && showSection('lyrics') && (
            <Fold
              id="lyrics"
              fixed
              className="lyrics-fold"
              title={t('Lyrics')}
              meta={
                lyricsSummary.lines
                  ? t('{synced} of {lines} lines synced', {
                      synced: lyricsSummary.synced,
                      lines: lyricsSummary.lines,
                    })
                  : t('No lyrics yet')
              }
            >
              <LyricsPanel
                key={sourceVersion}
                lyrics={lyrics}
                onLyrics={setLyrics}
                display={lyricsDisplay}
                onDisplay={changeLyricsDisplay}
                now={() => clock.get()}
                onSeek={seek}
                tapRef={lyricsTap}
                disabled={restoring || !!projectBusy}
                alignSource={lyricsAlignSource}
                wizardNext={wizardNext}
                onKaraoke={() => setKaraoke(true)}
                recordingName={media?.name}
                recordingLength={duration}
                phoneBar={phonePrepare ? phoneMiniBar : undefined}
              />
            </Fold>
          )}
          {media && showSection('midi') && (
            <Fold
              id="midi"
              fixed
              className="midi-fold"
              title={t('MIDI tracks')}
              meta={
                midiSong?.tracks.length
                  ? t('{n} tracks for external devices', { n: midiSong.tracks.length })
                  : t('For external devices')
              }
            >
              <MidiTracksPanel
                key={sourceVersion}
                song={midiSong}
                onSong={setMidiSong}
                duration={duration}
                clock={clock}
                onSeek={seek}
                scoreSync={scoreDocument?.recordingSync}
                tempo={songTempo}
                loops={loops}
                outputs={midiOutputNames}
                onSend={(output, messages) => {
                  const port = midiOutPrefs.ports[output];
                  if (!port)
                    return Promise.reject(
                      new Error(t('No MIDI port chosen for “{output}” (settings → MIDI).', { output })),
                    );
                  return sendMidi(port, messages);
                }}
                recordingName={media.name}
                disabled={restoring || !!projectBusy || band.role === 'slave'}
                notice={
                  !midiOutputPossible
                    ? t(
                        'This version of the app cannot send MIDI yet; the tracks are kept and play on the PC or iPhone.',
                      )
                    : midiSong && midiTracks.unmapped.length
                      ? t('No MIDI port on this device for: {names}', {
                          names: midiTracks.unmapped.join(', '),
                        })
                      : undefined
                }
              />
            </Fold>
          )}
          {media && showSection('sound') && (
            <Fold id="sound" fixed className="sound-fold" title={t('Sound')} meta={t('Presets per loop')}>
              {!nativeAudio && (
                <p className="side-hint">
                  {t('Effects need the native audio engine (audio settings). The choice per loop is kept.')}
                </p>
              )}
              <LoopSoundTable
                loops={loops}
                presets={sound.presets}
                projectSound={projectSound}
                selectedLoopId={selectedLoop?.id ?? null}
                onProject={(role, id) => setProjectSound((old) => withRole(old, role, id))}
                onLoop={setLoopSound}
                onProjectScene={(n) => setProjectSound((old) => withScene(old, n))}
                onLoopScene={setLoopScene}
                onOpenSound={isTauri() ? () => setArea('sound') : undefined}
              />
              <SceneMarksPanel
                key={sourceVersion}
                song={midiSong}
                onSong={setMidiSong}
                duration={duration}
                clock={clock}
                onSeek={seek}
                scoreSync={scoreDocument?.recordingSync}
                tempo={songTempo}
                loops={loops}
                presets={sound.presets}
                projectGuitar={projectSound?.guitar}
                disabled={restoring || !!projectBusy || band.role === 'slave'}
              />
            </Fold>
          )}
          {tabDraft.previousScore && showSection('score') && (
            <div className="score-restore">
              <span>{scoreDocument ? t('The score was replaced.') : t('The score was removed.')}</span>
              <button className="button subtle small" onClick={() => void restorePreviousScore()}>
                {t('Restore the previous score')}
              </button>
            </div>
          )}
          {practiceMode ? !scoreDocument && !projectLocked && scoreCard : showSection('score') && scoreCard}
          {showSection('score') && scoreDocument && scoreDocument.tracks.length > 1 && (
            <Fold
              id="solo-sections"
              className="solo-fold"
              title={t('Solo sections')}
              defaultOpen={false}
              meta={
                scoreDocument.solo?.sections.length
                  ? t('{n} solos · {track}', {
                      n: scoreDocument.solo.sections.length,
                      track:
                        scoreDocument.tracks.find((item) => item.id === scoreDocument.solo?.track)?.name ??
                        '',
                    })
                  : t('For a guitarist who takes over a solo')
              }
            >
              <SoloSectionsPanel
                doc={scoreDocument}
                clock={clock}
                toScore={scoreTimeOf}
                toMedia={mediaTimeOf}
                disabled={restoring || !!projectBusy || webClient}
                onChange={(next) => void changeSolo(next)}
                onLoop={(start, end, name) => void saveLoop({ start, end, name })}
              />
            </Fold>
          )}
          {showSection('score') && (
            <div className="practice-setup">
              {!mobileApp && selectedLoop && media?.kind === 'video' && !restoring && (
                <LoopTabTool
                  onResize={resizeLoopToScore}
                  mediaDuration={duration}
                  activeDocument={scoreDocument}
                  key={`${sourceVersion}:${selectedLoop.id}`}
                  active={area === 'studio'}
                  loop={selectedLoop}
                  source={media.nativePath}
                  blob={media.blob}
                  player={player.ref}
                  draft={tabDraft}
                  onDraft={setTabDraft}
                  onApply={applyTabScore}
                />
              )}
            </div>
          )}
          {media && (
            <AnalysisPanel
              hidden={!showSection('score')}
              settings={globalSettings}
              settingsReady={globalSettingsReady}
              onSettings={showSettings}
              key={sourceVersion}
              player={player.ref}
              onOriginalMuted={player.setOriginalMuted}
              engine={player.engine}
              nativePath={media.nativePath}
              blob={media.blob}
              start={a}
              end={b}
              valid={loopValid}
              duration={duration}
              silent={bandSilent || band.stemsLoading || (earGame && area === 'studio')}
              onWholeSong={() => {
                changeRange({ a: 0, b: duration }, 'both');
                setLooping(false);
              }}
              volume={volume}
              result={analysis}
              mix={stemMix}
              onResult={acceptAnalysis}
              onReviewNotes={() => setNotesReview('pending')}
              title={project?.snapshot.name || media.name}
              onConnectPc={() => showConnect('home')}
              onRange={(start, end) => {
                changeRange({ a: start, b: end }, 'both');
                setLooping(false);
              }}
            >
              {analysis &&
                scoreDocument &&
                scoreDocument.origin?.kind !== 'analysis' &&
                scoreDocument.tracks.length > 0 && (
                  <TrackStemMap
                    document={scoreDocument}
                    analysis={analysis}
                    disabled={restoring || !!projectBusy}
                    onChange={(track, stem) => void changeStemMap(track, stem)}
                  />
                )}
            </AnalysisPanel>
          )}
          {showSection('score') && analysis && notesPending(analysis, !!scoreDocument) && (
            <DetectedNotesReview
              key={`${analysis.start}:${analysis.end}`}
              analysis={analysis}
              rhythm={validBpm(rhythm.bpm) ? rhythm : undefined}
              activeDocument={scoreDocument}
              onTakeOver={async (document, range, target) => {
                await takeOverScore(document, range, target);
                setNotesReview('taken');
                setMessage(t('Detected notes taken over. The previous score can be restored.'));
              }}
              onDiscard={() => {
                setNotesReview('discarded');
                setMessage(t('Detected notes discarded. The tracks stay in the mixer.'));
              }}
            />
          )}
          <footer className="workspace-footer">
            <span>
              <Check size={14} />{' '}
              {project
                ? t('The project is saved automatically. All files stay local.')
                : t('Files stay local. Loops are saved automatically.')}
            </span>
            <button onClick={() => setHelp(true)}>
              {t('Shortcuts')} <kbd>?</kbd>
            </button>
          </footer>
        </div>
        {!notesFullScreen && sidePanel}
      </main>
      <div className="tab-tools-host" style={{ display: area === 'tools' ? undefined : 'none' }}>
        <TabTools
          active={area === 'tools'}
          onImport={(document) => {
            if (refuseLocked()) {
              setArea('studio');
              return;
            }
            midiGeneration.current++;
            restoreGeneration.current++;
            setRestoring(false);
            setBusy(false);
            materialEditable.current = true;
            player.pause();
            if (scoreDocument)
              setTabDraft((old) => ({ ...old, previousScore: serializeScore(scoreDocument) }));
            setScoreDocument(document);
            setScoreState(null);
            setScoreVersion((v) => v + 1);
            setArea('studio');
            setMessage(
              scoreDocument
                ? t('Score opened from the tools. The previous score can be restored.')
                : t(
                    'Score opened from the tools. To keep it with a loop, save the passage or use a saved loop.',
                  ),
            );
          }}
        />
      </div>
      {area === 'sound' && (
        <SoundPage
          onTuner={tunerAvailable ? () => setTunerOpen(true) : undefined}
          monitor={sound.monitor}
          onMonitor={nativeEngine || idleEngineAllowed ? sound.toggleMonitor : undefined}
          onInputs={() => {
            settingsOpenAt('recording');
            showSettings();
          }}
          onCabinets={() => changeAudioSettings({ ...audioSettings, realCab: false })}
          song={
            media
              ? {
                  start: sound.chosen,
                  label: selectedLoop
                    ? t('Loop “{name}”', { name: selectedLoop.name })
                    : t('Song “{name}”', { name: project?.snapshot.name || media.name }),
                  onUse: projectLocked ? undefined : chooseSound,
                }
              : undefined
          }
          expression={
            webClient
              ? undefined
              : {
                  ...expression.state,
                  devices: midi.devices,
                  problem:
                    midi.status === 'unsupported'
                      ? t('MIDI is not available in this version of the app.')
                      : midi.status === 'denied'
                        ? t('Access to MIDI devices was refused.')
                        : undefined,
                }
          }
          back={backToSongLink}
        />
      )}
      {area === 'connect' && (
        <ConnectPage
          onError={setMessage}
          webAccess={<WebAccessPanel />}
          homeService={<HomeServicePanel />}
          back={backToSongLink}
        />
      )}
      {tunerOpen && tunerAvailable && (
        <TunerPage
          engine={nativeEngine}
          settings={sound.settings}
          guitarInput={sound.inputs.guitar}
          onClose={closeTuner}
        />
      )}
      {gamesShown && (
        <GamesView
          doc={scoreDocument}
          kind={games!}
          onKind={playGame}
          passages={passages}
          song={wholeSong(scoreDocument, track, duration)}
          current={passageSet}
          looping={looping && loopValid}
          following={followingMaster}
          duration={duration}
          onPick={pickPassage}
          lane={(own, onClose) => notesView(onClose, { track: own })}
          songFor={songForGame}
          engine={nativeEngine}
          problem={engineProblem()}
          guitar={tunerAvailable}
          guitarInput={sound.inputs.guitar}
          onRelease={player.reclaim}
          onHearMyself={setGameHears}
          voice={earVoice ?? 'song'}
          onVoice={(voice) => setEarVoice(voice === 'guitar' ? voice : undefined)}
          onClose={() => {
            setGameLearn(false);
            setGames(null);
          }}
          midi={{
            trigger: midiPrefs.listen,
            available: !webClient && midi.status !== 'unsupported',
            devices: midi.devices,
            learning: gameLearn,
            onLearn: (on) => {
              if (on && !midiPrefs.enabled) changeMidiPrefs({ ...midiPrefs, enabled: true });
              setGameLearn(on);
            },
            onRemove: () => changeMidiPrefs({ ...midiPrefs, listen: null }),
            press: gameListen,
          }}
        />
      )}
      {unlockAsked && project && (
        <UnlockQuestion
          name={project.snapshot.name}
          onUnlock={() => void changeLock(project.path, false, true)}
          onClose={() => setUnlockAsked(false)}
        />
      )}
      {projectBusy && <ProjectBusyOverlay message={projectBusy} />}
      {(dragging || windowDrag) && <DropOverlay />}
      {help && <HelpDialog onClose={() => setHelp(false)} />}
      {jellyfinOpen && <JellyfinDialog onOpen={openJellyfin} onClose={() => setJellyfinOpen(false)} />}
    </div>
  );
}
/** In a browser: join the master first; the app starts once this browser has a token. */
function WebRoot() {
  const [joined, setJoined] = useState(() => !!webToken());
  useEffect(() => {
    const lost = () => setJoined(!!webToken());
    window.addEventListener(WEB_AUTH_EVENT, lost);
    return () => window.removeEventListener(WEB_AUTH_EVENT, lost);
  }, []);
  useEffect(() => (joined ? startWebPing() : undefined), [joined]);
  return joined ? <App /> : <WebJoin onJoined={() => setJoined(true)} />;
}
if (webClient) installWebPolyfills();
else {
  if (isTauri()) closeLeftEngine();
  restoreWebAccess();
  restoreHomeService();
}
createRoot(document.getElementById('root')!).render(webClient ? <WebRoot /> : <App />);
