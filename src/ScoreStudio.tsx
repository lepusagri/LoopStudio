import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronRight, Trash2 } from 'lucide-react';
import { FretworkEditor } from './FretworkEditor';
import { ExternalScoreEditor } from './ExternalScoreEditor';
import { androidPreview } from './platform';
import { reconcileScoreState, type ScoreOrigin, type ScoreSource } from './gp7Document';
import { Notation } from './Notation';
import { Fretboard, Waterfall } from './Instrument';
import { formatTime, isActive, noteName, type Note, type NoteTrack } from './music';
import { mappedTime, validAlignment, alignmentForPractice, type Alignment } from './scoreTransport';
import { SOUNDS, type SoundId } from './scoreSynth';
import { canInstallFullBank } from './soundBank';
import { useScoreSynth } from './useScoreSynth';
import { t } from './i18n';
import { Fold } from './Fold';
import { ScoreSongSync } from './ScoreSongSync';
import { scoreTimeAt, type ScoreBar, type ScoreSync, type SyncAnchor } from './scoreSync';

/** Same storage as the other folding sections (Fold): '1' open, '0' folded. */
const FOLD_KEY = 'loopstudio.fold.score';

export type ScorePlaybackState = {
  track: number;
  start: number;
  end: number;
  speed: number;
  loop: boolean;
  alignment: Alignment | null;
};
export type ScoreDocument = {
  externalEdit?: import('./externalScore').ExternalEdit;
  id: string;
  name: string;
  notes: Note[];
  tracks: NoteTrack[];
  duration: number;
  bpm: number;
  meter?: { numerator: number; denominator: number };
  barCount?: number;
  /** Played bars (repeats unfolded) with their start in score seconds. */
  bars?: ScoreBar[];
  /** Sync points stored in a Guitar Pro 8 file for its audio track. */
  gpSyncPoints?: SyncAnchor[];
  /** Whole-song sync with the recording; the score itself stays unchanged. */
  recordingSync?: ScoreSync;
  variableTiming?: boolean;
  edited?: boolean;
  gp?: ArrayBuffer;
  midi?: ArrayBuffer;
  gpFormat?: 'gp7';
  source?: ScoreSource;
  origin?: ScoreOrigin;
  conversionNote?: string;
  /**
   * Separated track (stem ID) chosen by hand for a score track; null = none. Tracks without an
   * entry are matched automatically (analysisTrack.ts). Saved with the score, so slaves get it.
   */
  stemMap?: Record<number, number | null>;
};
export function ScoreStudio({
  document: doc,
  media,
  mediaKey,
  a,
  b,
  onLoad,
  onRemove,
  initialState,
  onStateChange,
  onChange,
  active = true,
  editRequest = 0,
  loadLabel,
  initialView = 'notation',
  onViewChange,
  selectedTrack,
  onTrackChange,
  compact = false,
  onCompactChange,
  projectPath,
  externalContext,
  songDuration = 0,
  songBpm,
  onSyncChange,
}: {
  songDuration?: number;
  songBpm?: number | null;
  /** Saves the whole-song sync with the score (without counting as a note edit). */
  onSyncChange?: (sync: ScoreSync | undefined) => void;
  projectPath?: string;
  externalContext?: string;
  compact?: boolean;
  onCompactChange?: (compact: boolean) => void;
  loadLabel?: string;
  editRequest?: number;
  active?: boolean;
  onChange: (document: ScoreDocument) => Promise<void> | void;
  initialState?: ScorePlaybackState | null;
  onStateChange?: (state: ScorePlaybackState) => void;
  document: ScoreDocument;
  media: RefObject<HTMLVideoElement | null>;
  mediaKey: string;
  a: number | null;
  b: number | null;
  onLoad: () => void;
  /** Removes the score from the loop (or workspace); the caller keeps it for restoring. */
  onRemove?: () => void;
  initialView?: 'notation' | 'guitar' | 'piano';
  onViewChange?: (view: 'notation' | 'guitar' | 'piano') => void;
  selectedTrack?: number;
  onTrackChange?: (track: number) => void;
}) {
  const [track, setTrack] = useState(
      initialState?.track === -1 || doc.tracks.some((t) => t.id === initialState?.track)
        ? initialState!.track
        : (doc.tracks[0]?.id ?? -1),
    ),
    [time, setTime] = useState(initialState?.start ?? 0),
    [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (
      selectedTrack !== undefined &&
      (selectedTrack === -1 || doc.tracks.some((t) => t.id === selectedTrack)) &&
      selectedTrack !== track
    )
      setTrack(selectedTrack);
  }, [selectedTrack, doc.tracks, track]);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // While preparing, the score can be folded away; the practice view always shows it.
  const [folded, setFoldedState] = useState(() => {
    try {
      return localStorage.getItem(FOLD_KEY) === '0';
    } catch {
      return false;
    }
  });
  const setFolded = (next: boolean) => {
    setFoldedState(next);
    try {
      localStorage.setItem(FOLD_KEY, next ? '0' : '1');
    } catch {
      // Not remembering the state is fine.
    }
  };
  const collapsed = folded && !compact;
  const [speed, setSpeed] = useState(initialState?.speed ?? 1),
    [volume, setVolume] = useState(0.3),
    [view, setView] = useState(initialView),
    [leftHanded, setLeftHanded] = useState(false);
  const [start, setStart] = useState(initialState?.start ?? 0),
    [end, setEnd] = useState(initialState?.end ?? doc.duration),
    [loop, setLoop] = useState(initialState?.loop ?? false);
  const [alignment, setAlignment] = useState<Alignment | null>(initialState?.alignment ?? null),
    [linked, setLinked] = useState(!!initialState?.alignment && doc.origin?.kind === 'analysis'),
    // Whether the notes should join in when the recording starts.
    [follow, setFollow] = useState(!!initialState?.alignment || !!doc.recordingSync),
    // Following uses the whole-song sync instead of the A/B passage link.
    [songFollow, setSongFollow] = useState(!initialState?.alignment && !!doc.recordingSync),
    [error, setError] = useState('');
  const [editorOpen, setEditorOpen] = useState(false);
  const [externalBusy, setExternalBusy] = useState(false);
  const lastEditRequest = useRef(editRequest);
  useEffect(() => {
    if (editRequest !== lastEditRequest.current) {
      lastEditRequest.current = editRequest;
      if (externalBusy) return;
      setPlaying(false);
      setLinked(false);
      media.current?.pause();
      setEditorOpen(true);
    }
  }, [editRequest]);
  const previousDocument = useRef(doc);
  useEffect(() => {
    if (previousDocument.current !== doc) {
      const before = previousDocument.current;
      if (before.notes === doc.notes && before.tracks === doc.tracks && before.duration === doc.duration) {
        // Only sync or stem settings changed: keep playing and following.
        previousDocument.current = doc;
        return;
      }
      const next = reconcileScoreState(previousDocument.current, doc, {
        track,
        start,
        end,
        speed,
        loop,
        alignment,
      })!;
      previousDocument.current = doc;
      setPlaying(false);
      setLinked(false);
      setTrack(next.track);
      setStart(next.start);
      setEnd(next.end);
      setAlignment(next.alignment);
      clock.current = Math.min(clock.current, doc.duration);
    }
  }, [doc]);
  const clock = useRef(initialState?.start ?? 0),
    context = useRef<AudioContext | null>(null);
  const sampler = useScoreSynth(doc.tracks);
  const notes = useMemo(
    () => (track < 0 ? doc.notes : doc.notes.filter((n) => n.track === track)),
    [doc, track],
  );
  const activeNotes = [...new Set(notes.filter((note) => isActive(note, time)).map((note) => note.midi))];
  const practiceAlignment = alignmentForPractice(alignment, a, b);
  const controls = useRef({
    compact,
    practiceAlignment,
    playing,
    speed,
    volume,
    start,
    end,
    loop,
    linked,
    alignment,
    notes,
    sampler,
    sync: songFollow ? (doc.recordingSync ?? null) : null,
    practiceSync: doc.recordingSync ?? null,
  });
  controls.current = {
    compact,
    practiceAlignment,
    playing,
    speed,
    volume,
    start,
    end,
    loop,
    linked,
    alignment,
    notes,
    sampler,
    sync: songFollow ? (doc.recordingSync ?? null) : null,
    practiceSync: doc.recordingSync ?? null,
  };
  const previousMedia = useRef(mediaKey);
  useEffect(() => {
    if (previousMedia.current !== mediaKey) {
      setLinked(false);
      setFollow(false);
      setAlignment(null);
      previousMedia.current = mediaKey;
    }
  }, [mediaKey]);
  useEffect(() => {
    onStateChange?.({ track, start, end, speed, loop, alignment });
  }, [track, start, end, speed, loop, alignment, onStateChange]);
  useEffect(() => {
    let frame = 0,
      previous = performance.now(),
      lastTime = -1;
    // Notes currently held on the sampler, with their MIDI channel.
    const voices = new Map<Note, number>();
    let volume = -1;
    const silence = () => {
      voices.forEach((channel, n) => controls.current.sampler.synth.current?.noteOff(channel, n.midi));
      voices.clear();
    };
    const tick = (stamp: number) => {
      const c = controls.current,
        elapsed = Math.min(0.1, (stamp - previous) / 1000);
      previous = stamp;
      let running = c.playing;
      const follow = c.compact ? c.practiceAlignment : c.linked && !c.sync ? c.alignment : null;
      const songSync = c.compact ? (c.practiceAlignment ? null : c.practiceSync) : c.linked ? c.sync : null;
      if (follow && media.current) {
        const video = media.current,
          m = follow;
        const inside = video.currentTime >= m.mediaStart && video.currentTime < m.mediaEnd;
        clock.current = Math.max(0, Math.min(doc.duration, mappedTime(video.currentTime, m)));
        running = inside && !video.paused && !video.seeking;
      } else if (songSync && media.current) {
        const video = media.current,
          position = scoreTimeAt(songSync, video.currentTime);
        clock.current = Math.max(0, Math.min(doc.duration, position));
        running = position >= 0 && position < doc.duration && !video.paused && !video.seeking;
      } else if (running) {
        clock.current += elapsed * c.speed;
        if (c.loop && c.end > c.start && (clock.current >= c.end || clock.current < c.start))
          clock.current = c.start;
        if (clock.current >= doc.duration) {
          clock.current = doc.duration;
          setPlaying(false);
          running = false;
        }
      }
      if (!running || Math.abs(clock.current - lastTime) > 0.25) silence();
      const active =
        running && !c.compact
          ? c.notes.filter((n) => n.time <= clock.current && clock.current < n.time + n.duration)
          : [];
      for (const [n, channel] of voices)
        if (!active.includes(n)) {
          c.sampler.synth.current?.noteOff(channel, n.midi);
          voices.delete(n);
        }
      const synth = c.sampler.synth.current;
      if (synth && context.current?.state === 'running') {
        if (volume !== c.volume) synth.setVolume((volume = c.volume));
        for (const n of active.slice(0, 64))
          if (!voices.has(n)) {
            const channel = c.sampler.channels.get(n.track) ?? 0;
            synth.noteOn(channel, n.midi, n.velocity);
            voices.set(n, channel);
          }
      }
      lastTime = clock.current;
      setTime(clock.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      silence();
      controls.current.sampler.release();
      void context.current?.close();
      context.current = null;
    };
  }, [doc.id, doc.duration, media]);
  async function enableAudio() {
    if (!context.current) context.current = new AudioContext();
    await context.current.resume();
    void sampler.ensure(context.current);
  }
  async function toggle() {
    try {
      await enableAudio();
      if (clock.current >= doc.duration) clock.current = loop ? start : 0;
      setLinked(false);
      setPlaying(!playing);
    } catch {
      setError(t('Score playback could not be started.'));
    }
  }
  useEffect(() => {
    if (!active) {
      setPlaying(false);
      setLinked(false);
    }
  }, [active]);
  // One transport: when the recording starts and the passage is linked, the notes join in.
  useEffect(() => {
    if (!active || compact || !follow || !(songFollow ? doc.recordingSync : alignment) || linked) return;
    const started = (event: Event) => {
      if (event.target !== media.current) return;
      setPlaying(false);
      setLinked(true);
      enableAudio().catch(() => undefined);
    };
    document.addEventListener('play', started, true);
    return () => document.removeEventListener('play', started, true);
  }, [active, compact, follow, alignment, linked, media, songFollow, doc.recordingSync]);
  useEffect(() => {
    if (compact) {
      setPlaying(false);
      if (track < 0 && doc.tracks.length) {
        setTrack(doc.tracks[0].id);
        onTrackChange?.(doc.tracks[0].id);
      }
    }
  }, [compact]);
  const candidate = { scoreStart: start, scoreEnd: end, mediaStart: a ?? -1, mediaEnd: b ?? -1 };
  return (
    <section
      className={`score-studio instrument-card ${compact ? 'score-practice' : ''} ${collapsed ? 'score-folded' : ''}`}
      aria-label={t('Loop score')}
    >
      {compact ? (
        <div className="practice-score-bar">
          <span className="practice-score-track">
            {doc.tracks.length > 1 ? (
              <select
                aria-label={t('Track')}
                value={track}
                onChange={(e) => {
                  const next = +e.target.value;
                  setTrack(next);
                  onTrackChange?.(next);
                }}
              >
                {doc.tracks.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            ) : (
              (doc.tracks.find((item) => item.id === track)?.name ?? doc.name)
            )}{' '}
            · {t('follows the video')}
          </span>
          <button className="button subtle small" onClick={() => onCompactChange?.(false)}>
            {t('Prepare')}
          </button>
        </div>
      ) : (
        <>
          <div className="score-header">
            <div className="score-title">
              <h2>
                <button
                  className="score-fold"
                  aria-expanded={!collapsed}
                  title={collapsed ? t('Show the score') : t('Fold the score away')}
                  onClick={() => setFolded(!collapsed)}
                >
                  <ChevronRight size={16} className="fold-chevron" aria-hidden="true" />
                  {t('Score')}
                </button>
              </h2>
              <span>{doc.name}</span>
            </div>
            <div className="tabs score-tabs" role="tablist">
              {[
                ['notation', t('Notation & tablature')],
                ['guitar', t('Fretboard')],
                ['piano', t('Piano waterfall')],
                ['edit', t('Edit notes')],
              ].map(([id, name]) => (
                <button
                  role="tab"
                  aria-selected={view === id}
                  disabled={externalBusy}
                  className={view === id ? 'active' : ''}
                  key={id}
                  onClick={() => {
                    setFolded(false);
                    if (id === 'edit') {
                      setPlaying(false);
                      setLinked(false);
                      media.current?.pause();
                      setEditorOpen(true);
                    } else {
                      const next = id as 'notation' | 'guitar' | 'piano';
                      setView(next);
                      onViewChange?.(next);
                    }
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
            <button className="button subtle" disabled={externalBusy} onClick={onLoad}>
              {loadLabel ?? t('Load MIDI / Guitar Pro')}
            </button>
            {onRemove &&
              (confirmRemove ? (
                <span className="score-remove-confirm" role="group">
                  <button
                    className="button danger"
                    onClick={() => {
                      setConfirmRemove(false);
                      onRemove();
                    }}
                  >
                    {t('Yes, remove score')}
                  </button>
                  <button className="button subtle" onClick={() => setConfirmRemove(false)}>
                    {t('Cancel')}
                  </button>
                </span>
              ) : (
                <button
                  className="button subtle"
                  disabled={externalBusy}
                  title={t('Removes the score from this loop. It can be restored afterwards.')}
                  onClick={() => setConfirmRemove(true)}
                >
                  <Trash2 size={14} /> {t('Remove score')}
                </button>
              ))}
          </div>
          <div className="score-body" hidden={collapsed}>
            <div className="score-toolbar">
              <button
                className="button light"
                title={t(
                  'Own playback with instrument sounds (SoundFont). The chosen track controls display and sound selection.',
                )}
                onClick={() => void toggle()}
              >
                {playing && !linked ? t('Pause notes') : t('Play notes')}
              </button>
              <button
                className="button subtle"
                onClick={() => {
                  setPlaying(false);
                  setLinked(false);
                  clock.current = 0;
                }}
              >
                {t('Stop')}
              </button>
              <span className="score-time">
                {formatTime(time)} / {formatTime(doc.duration)}
              </span>
              <label>
                <span>{t('Track')}</span>
                <select
                  value={track}
                  onChange={(e) => {
                    const next = +e.target.value;
                    setTrack(next);
                    onTrackChange?.(next);
                  }}
                >
                  <option value={-1}>{t('All tracks')}</option>
                  {doc.tracks.map((item) => (
                    <option value={item.id} key={item.id}>
                      {item.name} · {t('{count} notes', { count: item.count })}
                    </option>
                  ))}
                </select>
              </label>
              {(() => {
                const selected = doc.tracks.find((item) => item.id === track);
                return (
                  <label title={selected ? undefined : t('Choose a track to change its sound')}>
                    <span>{t('Sound')}</span>
                    <select
                      aria-label={t('Sound of the track')}
                      disabled={!selected}
                      value={selected ? sampler.soundFor(selected) : ''}
                      onChange={(e) => selected && sampler.setSound(selected, e.target.value as SoundId)}
                    >
                      {!selected && <option value="">{t('per track')}</option>}
                      {SOUNDS.map((sound) => (
                        <option key={sound.id} value={sound.id}>
                          {t(sound.label)}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })()}
              <label
                title={linked ? t('The recording sets the tempo while the notes follow it.') : undefined}
              >
                <span>{t('Tempo')}</span>
                <select disabled={linked} value={speed} onChange={(e) => setSpeed(+e.target.value)}>
                  {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => (
                    <option key={v} value={v}>
                      {v * 100} %
                    </option>
                  ))}
                </select>
              </label>
              <label className="score-volume">
                <span>{t('Score volume')}</span>
                <input
                  aria-label={t('Score volume')}
                  type="range"
                  min="0"
                  max="1"
                  step=".01"
                  value={volume}
                  onChange={(e) => setVolume(+e.target.value)}
                />
              </label>
              {view === 'guitar' && (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={leftHanded}
                    onChange={(e) => setLeftHanded(e.target.checked)}
                  />{' '}
                  {t('Left-handed')}
                </label>
              )}
              {sampler.status === 'loading' && <span className="muted">{t('Loading sound …')}</span>}
              {canInstallFullBank() && sampler.fullBank !== true && (
                <button
                  className="button subtle small"
                  disabled={sampler.installing}
                  title={t('MuseScore sound library (MIT): piano and guitars in better quality')}
                  onClick={() => void sampler.installFull()}
                >
                  {sampler.installing ? t('Loading better sounds …') : t('Load better sounds (51 MB)')}
                </button>
              )}
              {sampler.error && <span className="engine-error">{sampler.error}</span>}
            </div>
            <input
              className="score-seek"
              aria-label={t('Position in the score file')}
              disabled={linked}
              type="range"
              min="0"
              max={doc.duration}
              step=".01"
              value={time}
              onChange={(e) => {
                clock.current = +e.target.value;
                setTime(clock.current);
              }}
            />
            <ScoreSongSync
              doc={doc}
              media={media}
              time={time}
              songDuration={songDuration}
              songBpm={songBpm}
              following={linked && songFollow && !!doc.recordingSync}
              onChange={(next) => {
                onSyncChange?.(next);
                if (!next && songFollow) {
                  setLinked(false);
                  setSongFollow(false);
                  setFollow(false);
                } else if (next && !linked) {
                  setSongFollow(true);
                  setFollow(true);
                }
              }}
              onFollow={async (on) => {
                if (on && !doc.recordingSync) onSyncChange?.({ rate: 1, anchors: [] });
                setPlaying(false);
                setSongFollow(on);
                setFollow(on);
                setLinked(on);
                if (on)
                  try {
                    await enableAudio();
                  } catch {
                    // The notes still follow the recording visually.
                  }
              }}
            />
            <Fold
              id="score-sync"
              defaultOpen={!alignment}
              className="score-sync"
              title={t('Link a passage (A/B)')}
              meta={
                linked && !songFollow
                  ? t('Follows the recording')
                  : alignment
                    ? t('{scoreStart}–{scoreEnd} notes ↔ {mediaStart}–{mediaEnd} recording', {
                        scoreStart: formatTime(alignment.scoreStart),
                        scoreEnd: formatTime(alignment.scoreEnd),
                        mediaStart: formatTime(alignment.mediaStart),
                        mediaEnd: formatTime(alignment.mediaEnd),
                      })
                    : t('Not linked')
              }
            >
              <div className="score-controls">
                <label>
                  {t('Score passage from')}{' '}
                  <input
                    aria-label={t('Score passage start')}
                    type="number"
                    min="0"
                    max={doc.duration}
                    step=".1"
                    value={start}
                    onChange={(e) => setStart(+e.target.value)}
                  />{' '}
                  s
                </label>
                <button className="button subtle small" onClick={() => setStart(time)}>
                  {t('Start here')}
                </button>
                <label>
                  {t('to')}{' '}
                  <input
                    aria-label={t('Score passage end')}
                    type="number"
                    min="0"
                    max={doc.duration}
                    step=".1"
                    value={end}
                    onChange={(e) => setEnd(+e.target.value)}
                  />{' '}
                  s
                </label>
                <button className="button subtle small" onClick={() => setEnd(time)}>
                  {t('End here')}
                </button>
                <label>
                  <input
                    type="checkbox"
                    checked={loop}
                    disabled={end <= start}
                    onChange={(e) => setLoop(e.target.checked)}
                  />{' '}
                  {t('Loop notes')}
                </label>
              </div>
              <div className="score-controls">
                <button
                  className="button subtle"
                  disabled={!validAlignment(candidate) || end > doc.duration}
                  title={!validAlignment(candidate) ? t('Choose a passage in both players.') : undefined}
                  onClick={async () => {
                    setAlignment(candidate);
                    setSongFollow(false);
                    setFollow(true);
                    try {
                      await enableAudio();
                    } catch {
                      // The notes still follow the recording visually.
                    }
                    setPlaying(false);
                    setLinked(true);
                  }}
                >
                  {t('Link score passage with recording A/B')}
                </button>
                <button
                  className="button subtle"
                  disabled={!alignment}
                  onClick={async () => {
                    try {
                      await enableAudio();
                      setPlaying(false);
                      setSongFollow(false);
                      setFollow(!linked);
                      setLinked(!linked);
                    } catch {
                      setError(t('Audio could not be enabled.'));
                    }
                  }}
                >
                  {linked ? t('Unlink') : t('Follow recording')}
                </button>
                <span className="muted">
                  {linked
                    ? t(
                        'The recording controls position and tempo of the notes. Start playback above. Outside the linked passage the score sound stays silent.',
                      )
                    : t('Linked notes start with the big play button above.')}
                </span>
              </div>
            </Fold>
            {!androidPreview && (
              <ExternalScoreEditor
                document={doc}
                project={projectPath}
                context={externalContext ?? doc.id}
                active={active}
                disabled={editorOpen}
                onBusyChange={setExternalBusy}
                onPause={() => {
                  setPlaying(false);
                  setLinked(false);
                  media.current?.pause();
                }}
                onChange={onChange}
              />
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {(compact || (view === 'notation' && !collapsed)) && (
        <Notation compact={compact} doc={doc} track={track} notes={notes} time={time} />
      )}
      {!compact &&
        !collapsed &&
        (view === 'guitar' ? (
          <Fretboard notes={notes} time={time} leftHanded={leftHanded} originalPositions={!!doc.gp} />
        ) : view === 'piano' ? (
          <Waterfall notes={notes} time={time} playing={playing || linked} />
        ) : null)}
      {!compact && !collapsed && (
        <div className="note-status">
          <span>{t('NOW')}</span>
          <div className="note-chips">
            {activeNotes.length ? (
              activeNotes.map((midi) => <span key={midi}>{noteName(midi, true)}</span>)
            ) : (
              <small>—</small>
            )}
          </div>
          <span className="note-source">{doc.name}</span>
        </div>
      )}
      {!compact && !collapsed && doc.conversionNote && (
        <p className="analysis-hint score-description">{doc.conversionNote}</p>
      )}
      {editorOpen && (
        <FretworkEditor document={doc} track={track} onSave={onChange} onClose={() => setEditorOpen(false)} />
      )}
    </section>
  );
}
