import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type ReactNode,
} from 'react';
import type { AlphaTabApi } from '@coderline/alphatab';
import { ArrowLeft, ArrowRight, Minus, Moon, Pause, Play, Plus, Repeat2, Sun, Type, X } from 'lucide-react';
import { karaokeAt, voiceLines } from './karaoke';
import { timeLyrics, type LyricLine } from './lyrics';
import { notationTex } from './notationData';
import { assignFingerings } from './fingering';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import type { ScoreDocument } from './ScoreStudio';
import { formatTime } from './music';
import type { ChordEvent } from './chords';
import { LyricsLines } from './LyricsView';
import { BarChartView, PER_ROW, defaultPerRow, nextPerRow, type PerRow } from './BarChartView';
import { chartBars } from './barChart';
import { DEFAULT_SPACING, SPACINGS } from './laneData';
import { LaneMap, NoteLane } from './NoteLane';
import { scoreBars } from './ScoreSongSync';
import { SoloMenu } from './SoloMenu';
import { FretboardToggle, SoloFretboard } from './SoloFretboard';
import {
  barIndexAt,
  paleSoloBars,
  sectionName,
  sectionTimes,
  soloAt,
  soloStack,
  takenSections,
  useSoloPrefs,
  writtenRange,
  type SoloSection,
  type SoloStack,
} from './soloSections';
import { t } from './i18n';
import { holdScreenAwake } from './keepAwake';
import { DARK_NOTATION, LIGHT_NOTATION } from './notationColors';

export type InstrumentSettings = {
  /**
   * How the notes are drawn, or `bars`: the chords bar by bar (solos as notes in their place), or
   * `lane`: blocks travelling down a 3D neck.
   */
  staff: 'tab' | 'score' | 'both' | 'bars' | 'lane';
  /** Note lane: the low string on top, as when looking down at the guitar. */
  lowOnTop: boolean;
  leftHanded: boolean;
  /** Note lane: room between the blocks (an index of SPACINGS). */
  spacing: number;
  /** Bars to a row in the chord chart. */
  perRow: PerRow;
  size: 0 | 1 | 2;
  theme: 'light' | 'dark';
  /** Set once the background was switched by hand; until then the notes are dark. */
  themeChosen?: boolean;
  lyrics: boolean;
  /** Text size of the lyrics with chords (an index of LYRIC_SIZES), set apart from the notes. */
  text: number;
};
const KEY = 'loopstudio.instrumentView';
const SCALES = [1, 1.3, 1.7];
/** Text sizes of the lyrics with chords (taking over a solo). */
const LYRIC_SIZES = [22, 28, 34, 42, 52];
/** How long the transport and the side panel stay over the notes after the last touch. */
const HIDE_AFTER = 2000;

export function loadInstrumentSettings(): InstrumentSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<InstrumentSettings>;
    return {
      staff: raw.staff && ['score', 'both', 'bars', 'lane'].includes(raw.staff) ? raw.staff : 'tab',
      lowOnTop: raw.lowOnTop !== false,
      leftHanded: raw.leftHanded === true,
      spacing: typeof raw.spacing === 'number' && SPACINGS[raw.spacing] ? raw.spacing : DEFAULT_SPACING,
      perRow: raw.perRow && PER_ROW.includes(raw.perRow) ? raw.perRow : defaultPerRow(),
      size: raw.size === 0 || raw.size === 2 ? raw.size : 1,
      theme: raw.themeChosen && raw.theme === 'light' ? 'light' : 'dark',
      themeChosen: raw.themeChosen === true,
      lyrics: raw.lyrics !== false,
      text: typeof raw.text === 'number' && LYRIC_SIZES[raw.text] ? raw.text : 2,
    };
  } catch {
    return {
      staff: 'tab',
      lowOnTop: true,
      leftHanded: false,
      spacing: DEFAULT_SPACING,
      perRow: defaultPerRow(),
      size: 1,
      theme: 'dark',
      lyrics: true,
      text: 2,
    };
  }
}

function saveInstrumentSettings(settings: InstrumentSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Remembering the settings is a convenience only.
  }
}

type Props = {
  doc: ScoreDocument;
  /** The musician's own track. */
  track: number;
  clock: PlaybackClock;
  /** Turns a time in the recording into the score's time (the link between both, if set). */
  toScore: (time: number) => number;
  title: string;
  /** For example the position in the setlist. */
  subtitle?: string;
  lyrics?: LyricLine[];
  duration: number;
  /** The chords themselves, for the lyrics with chords (taking over a solo). */
  chordEvents?: ChordEvent[];
  /** Transposition of the playback, so the chords match what sounds. */
  semitones?: number;
  /** Jumps to a time in the recording (a tap on a lyrics line). */
  onSeekTo?: (time: number) => void;
  /** Turns a score time back into the recording's time (a tap on a bar of the chord chart). */
  toMedia?: (scoreTime: number) => number;
  /** Makes another track the musician's own, here and in the practice view. */
  onTrack: (id: number) => void;
  playing: boolean;
  onPlayPause: () => void;
  /** Moves the playback by this many seconds. */
  onSeek: (delta: number) => void;
  looping: boolean;
  /** Switches the loop on or off; missing while no loop passage is set. */
  onLoop?: () => void;
  /** The practice and mix panel, collapsible on the right. */
  side?: ReactNode;
  onClose: () => void;
};

/**
 * The musician's own track over the whole screen, page by page like a sheet: the page scrolls
 * along, the current bar is marked. Follows the playback clock, so on a band tablet it follows
 * the master by itself.
 */
export function InstrumentView({
  doc,
  track,
  clock,
  toScore,
  title,
  subtitle,
  lyrics,
  chordEvents = [],
  semitones = 0,
  onSeekTo,
  toMedia,
  duration,
  onTrack,
  playing,
  onPlayPause,
  onSeek,
  looping,
  onLoop,
  side,
  onClose,
}: Props) {
  const time = usePlaybackTime(clock);
  const scoreTime = toScore(time);
  const [settings, setSettings] = useState(loadInstrumentSettings);
  const [error, setError] = useState('');
  const [noTab, setNoTab] = useState(false);
  const [bar, setBar] = useState<Bar | null>(null);
  const trackId = track >= 0 ? track : (doc.tracks[0]?.id ?? 0);
  const trackName = doc.tracks.find((item) => item.id === trackId)?.name ?? doc.name;
  const timed = useMemo(() => (lyrics ? timeLyrics(lyrics, duration || Infinity) : []), [lyrics, duration]);
  const sung = settings.lyrics && timed.length ? karaokeAt(timed, time) : null;
  const lyricLine = sung?.line?.text ?? (sung?.next ? `… ${sung.next.text}` : '');

  // Taking over a solo. "One below the other": the solo track runs under the own one all
  // through the song, pale outside the taken-over solos. "Switch": near a solo the line shows
  // the solo track instead. "Chords and lyrics": the lyrics run on, each solo stands as notes in
  // its place between the lines.
  const [soloPrefs] = useSoloPrefs();
  // The chords bar by bar, with the sung words small above.
  const chart = useMemo(() => {
    if (!chordEvents.length || !lyrics) return [];
    const lines = timeLyrics(voiceLines(lyrics, 1), duration || Infinity).filter((line) => line.text.trim());
    return chartBars(scoreBars(doc), doc.duration, chordEvents, lines, toScore, semitones);
  }, [doc, chordEvents, lyrics, duration, toScore, semitones]);
  const laneMode = settings.staff === 'lane';
  const barsMode = settings.staff === 'bars' && chart.length > 0;
  // Notes drawn by alphaTab never show the chord chart: there "bars" stands for tablature.
  const sheetSettings = useMemo(
    () =>
      settings.staff === 'bars' || settings.staff === 'lane'
        ? { ...settings, staff: 'tab' as const }
        : settings,
    [settings],
  );
  const setup = doc.solo;
  const taken = useMemo(() => takenSections(setup, soloPrefs, trackId), [setup, soloPrefs, trackId]);
  const moment = setup && taken.length ? soloAt(doc, setup, taken, scoreTime) : null;
  const chordsMode = !barsMode && !laneMode && soloPrefs.view === 'chords' && taken.length > 0;
  /** Chords instead of notes: the lyrics with chords, or the chord chart. */
  const textMode = chordsMode || barsMode;
  const stack = useMemo(
    () => (!barsMode && !laneMode && soloPrefs.view === 'stack' ? soloStack(doc, setup, taken) : null),
    [barsMode, laneMode, soloPrefs.view, doc, setup, taken],
  );
  // Without a Guitar Pro file only one track can be drawn: then the line switches instead.
  const switching = !!moment && !textMode && !laneMode && !stack;
  // The bar in the header comes from the full sheet; without it it would stand still.
  const allBars = laneMode ? scoreBars(doc) : [];
  const headerBar: Bar | null = laneMode
    ? { index: Math.max(1, barIndexAt(allBars, scoreTime) + 1), total: allBars.length, section: '' }
    : textMode
      ? null
      : bar;
  const soloShown = switching && moment.phase !== 'warn';
  const soloRange = moment && setup ? writtenRange(doc, moment.section, setup.lead) : undefined;
  const soloName = moment && setup ? sectionName(setup, moment.section) : '';
  const soloStatus = (section: SoloSection) => {
    if (moment?.section.id !== section.id) return t('{n} bars', { n: section.to - section.from + 1 });
    if (moment.phase === 'solo') return t('Bar {bar} of {bars}', { bar: moment.bar, bars: moment.length });
    return moment.until === 1 ? t('in 1 bar') : t('in {n} bars', { n: moment.until });
  };
  const solos =
    textMode && setup
      ? taken.map((section) => {
          const active = moment?.section.id === section.id && moment.phase !== 'warn';
          const times = sectionTimes(doc, section);
          return {
            key: section.id,
            at: times.start,
            from: times.start,
            to: times.end,
            focus: active,
            node: (
              <div className={`instrument-solo-block${active ? ' active' : ''}`}>
                <div className="instrument-solo-head">
                  <strong>{sectionName(setup, section)}</strong>
                  <span>{soloStatus(section)}</span>
                  {moment?.section.id === section.id && moment.phase === 'solo' && (
                    <span className="instrument-solo-progress" aria-hidden="true">
                      <span style={{ width: `${(moment.bar / moment.length) * 100}%` }} />
                    </span>
                  )}
                </div>
                <NotesSheet
                  doc={doc}
                  tracks={[setup.track]}
                  range={writtenRange(doc, section)}
                  settings={sheetSettings}
                  scoreTime={scoreTime}
                  className="inline"
                  follow={active}
                  onError={setError}
                />
              </div>
            ),
          };
        })
      : [];

  function change(next: InstrumentSettings) {
    setSettings(next);
    saveInstrumentSettings(next);
  }

  // Transport and side panel lie over the notes: a touch on the sheet shows them, they hide again
  // shortly after, but not while a finger or the mouse is on them or a list of choices is open.
  const [controls, setControls] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const held = useRef({ pointer: false, select: false });
  const showControls = useCallback(() => {
    setControls(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current =
      held.current.pointer || held.current.select ? null : setTimeout(() => setControls(false), HIDE_AFTER);
  }, []);
  function hideControls() {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setControls(false);
  }
  function hold(kind: 'pointer' | 'select', on: boolean) {
    held.current[kind] = on;
    showControls();
  }
  const overlay = {
    onPointerEnter: () => hold('pointer', true),
    onPointerLeave: () => hold('pointer', false),
    onFocus: (event: FocusEvent) =>
      event.target instanceof HTMLSelectElement ? hold('select', true) : showControls(),
    onBlur: (event: FocusEvent) => {
      if (event.target instanceof HTMLSelectElement) hold('select', false);
    },
  };

  useEffect(() => {
    // The controls start shown and hide after a moment, as after a touch.
    hideTimer.current = setTimeout(() => setControls(false), HIDE_AFTER);
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      else showControls();
    };
    window.addEventListener('keydown', close);
    // Keep the screen on while playing along.
    const release = holdScreenAwake();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      window.removeEventListener('keydown', close);
      release();
    };
  }, [onClose, showControls]);

  const progress = doc.duration > 0 ? Math.max(0, Math.min(1, scoreTime / doc.duration)) : 0;
  return (
    <div
      className={`instrument-view theme-${laneMode ? 'dark lane' : settings.theme}`}
      role="dialog"
      aria-label={t('Full screen notes')}
    >
      <header className="karaoke-head with-title">
        <div className="fullscreen-titlebar">
          <h1 className="fullscreen-title">{title}</h1>
          <button className="karaoke-button fullscreen-close" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <div className="karaoke-meta">
          <span className="karaoke-title instrument-title">
            {doc.tracks.length > 1 ? (
              <select
                className="instrument-track"
                aria-label={t('Instrument')}
                value={trackId}
                onChange={(event) => onTrack(+event.target.value)}
              >
                {doc.tracks.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{trackName}</strong>
            )}
            <SoloMenu doc={doc} ownTrack={trackId} />
          </span>
          <span>
            {[
              subtitle,
              headerBar && headerBar.total
                ? t('Bar {bar}/{bars}', { bar: headerBar.index, bars: headerBar.total })
                : '',
              headerBar?.section,
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
      </header>
      {laneMode ? (
        <LaneMap
          doc={doc}
          track={trackId}
          progress={progress}
          onSeek={(at) => toMedia && onSeekTo?.(toMedia(at))}
        />
      ) : (
        <div className="instrument-progress" aria-hidden="true">
          <div style={{ width: `${Math.round(progress * 1000) / 10}%` }} />
        </div>
      )}
      <div className="instrument-body">
        <div className="instrument-main" onClick={() => (controls ? hideControls() : showControls())}>
          {error && <p className="instrument-error">{error}</p>}
          {noTab && !laneMode && (
            <p className="instrument-hint">{t('This track has no tablature; it shows the notes.')}</p>
          )}
          {moment && !textMode && (
            <div className={`instrument-solo-note ${moment.phase}`} role="status">
              <strong>
                {moment.phase === 'solo'
                  ? soloName
                  : moment.until === 1
                    ? t('{name} in 1 bar', { name: soloName })
                    : t('{name} in {n} bars', { name: soloName, n: moment.until })}
              </strong>
              {moment.phase === 'solo' ? (
                <>
                  <span>{t('Bar {bar} of {bars}', { bar: moment.bar, bars: moment.length })}</span>
                  <span className="instrument-solo-progress" aria-hidden="true">
                    <span style={{ width: `${(moment.bar / moment.length) * 100}%` }} />
                  </span>
                </>
              ) : (
                <span>{doc.tracks.find((item) => item.id === setup?.track)?.name}</span>
              )}
            </div>
          )}
          {laneMode ? (
            <NoteLane
              key={trackId}
              doc={doc}
              track={trackId}
              solo={setup && taken.length ? { track: setup.track, sections: taken } : null}
              clock={clock}
              toScore={toScore}
              lowOnTop={settings.lowOnTop}
              leftHanded={settings.leftHanded}
              spacing={settings.spacing}
            />
          ) : barsMode ? (
            <div
              className="instrument-chords"
              style={{ ['--lyrics-size' as string]: `${LYRIC_SIZES[settings.text]}px` } as CSSProperties}
            >
              <BarChartView
                chart={chart}
                clock={clock}
                toScore={toScore}
                onSeek={(at) => toMedia && onSeekTo?.(toMedia(at))}
                perRow={settings.perRow}
                words={settings.lyrics}
                beatsPerBar={doc.meter?.numerator ?? 4}
                inserts={solos.map((solo) => ({
                  ...solo,
                  node: (
                    <div key={solo.key} className="lyrics-view-insert">
                      {solo.node}
                    </div>
                  ),
                }))}
              />
            </div>
          ) : chordsMode ? (
            <div
              className="instrument-chords"
              style={{ ['--lyrics-size' as string]: `${LYRIC_SIZES[settings.text]}px` } as CSSProperties}
            >
              <LyricsLines
                lyrics={lyrics ?? []}
                clock={clock}
                duration={duration}
                chords={chordEvents}
                toScore={toScore}
                semitones={semitones}
                onSeek={(at) => onSeekTo?.(at)}
                inserts={solos}
              />
            </div>
          ) : (
            <NotesSheet
              doc={doc}
              tracks={stack ? [trackId, stack.track] : [trackId]}
              stack={stack}
              settings={sheetSettings}
              scoreTime={scoreTime}
              className={soloShown ? 'parked' : ''}
              onBar={setBar}
              onNoTab={setNoTab}
              onError={setError}
            />
          )}
          {switching && setup && soloRange && moment && (
            <NotesSheet
              key={moment.section.id}
              doc={doc}
              tracks={[setup.track]}
              range={soloRange}
              settings={sheetSettings}
              scoreTime={scoreTime}
              className={`solo-sheet ${soloShown ? 'shown' : 'parked'}`}
              onBar={soloShown ? setBar : undefined}
              onError={setError}
            />
          )}
          <SoloFretboard doc={doc} track={trackId} time={scoreTime} semitones={semitones} />
          {lyricLine && !textMode && <div className="instrument-lyrics">{lyricLine}</div>}
        </div>
        {side && (
          <div className={`instrument-side${controls ? ' shown' : ''}`} {...overlay}>
            {side}
          </div>
        )}
      </div>
      <div className={`instrument-bar${controls ? ' shown' : ''}`} {...overlay}>
        <div className="instrument-playback">
          <button className="karaoke-button" title={t('Back 5 seconds (←)')} onClick={() => onSeek(-5)}>
            <ArrowLeft size={20} />
          </button>
          <button
            className="karaoke-button play"
            title={playing ? t('Pause (space)') : t('Play (space)')}
            disabled={!duration}
            onClick={onPlayPause}
          >
            {playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
          </button>
          <button className="karaoke-button" title={t('Forward 5 seconds (→)')} onClick={() => onSeek(5)}>
            <ArrowRight size={20} />
          </button>
          <span className="instrument-time">
            {formatTime(time)} / {formatTime(duration)}
          </span>
          <button
            className={`karaoke-button${looping && onLoop ? ' active' : ''}`}
            title={t('Toggle loop (L)')}
            aria-pressed={looping}
            disabled={!onLoop}
            onClick={onLoop}
          >
            <Repeat2 size={20} />
          </button>
        </div>
        <div className="instrument-settings">
          <div className="instrument-staff" role="radiogroup" aria-label={t('Staff')}>
            {(
              [
                ['tab', t('Tab')],
                ['score', t('Notes')],
                ['both', t('Both')],
                ...(chart.length ? [['bars', t('Bars')] as const] : []),
                ['lane', t('3D')],
              ] as const
            ).map(([staff, label]) => (
              <button
                key={staff}
                role="radio"
                aria-checked={settings.staff === staff}
                className={`karaoke-button wide${settings.staff === staff ? ' active' : ''}`}
                onClick={() => change({ ...settings, staff })}
              >
                {label}
              </button>
            ))}
          </div>
          {barsMode && (
            <button
              className="karaoke-button wide"
              title={t('Bars per row')}
              onClick={() => change({ ...settings, perRow: nextPerRow(settings.perRow) })}
            >
              {t('{count} bars per row', { count: settings.perRow })}
            </button>
          )}
          {textMode && (
            <span className="instrument-size" role="group" aria-label={t('Text size')}>
              <span>{t('Text')}</span>
              <button
                className="karaoke-button"
                aria-label={t('Smaller lyrics')}
                disabled={settings.text === 0}
                onClick={() => change({ ...settings, text: settings.text - 1 })}
              >
                <Minus size={20} />
              </button>
              <button
                className="karaoke-button"
                aria-label={t('Larger lyrics')}
                disabled={settings.text === LYRIC_SIZES.length - 1}
                onClick={() => change({ ...settings, text: settings.text + 1 })}
              >
                <Plus size={20} />
              </button>
            </span>
          )}
          {laneMode && (
            <>
              <span className="instrument-size" role="group" aria-label={t('Room between the blocks')}>
                <span>{t('Spacing')}</span>
                <button
                  className="karaoke-button"
                  aria-label={t('Less room, see further ahead')}
                  title={t('Less room, see further ahead')}
                  disabled={settings.spacing === 0}
                  onClick={() => change({ ...settings, spacing: settings.spacing - 1 })}
                >
                  <Minus size={20} />
                </button>
                <button
                  className="karaoke-button"
                  aria-label={t('More room, fewer blocks')}
                  title={t('More room, fewer blocks')}
                  disabled={settings.spacing === SPACINGS.length - 1}
                  onClick={() => change({ ...settings, spacing: settings.spacing + 1 })}
                >
                  <Plus size={20} />
                </button>
              </span>
              <button
                className={`karaoke-button wide${settings.lowOnTop ? ' active' : ''}`}
                aria-pressed={settings.lowOnTop}
                onClick={() => change({ ...settings, lowOnTop: !settings.lowOnTop })}
              >
                {t('Low string on top')}
              </button>
              <button
                className={`karaoke-button wide${settings.leftHanded ? ' active' : ''}`}
                aria-pressed={settings.leftHanded}
                onClick={() => change({ ...settings, leftHanded: !settings.leftHanded })}
              >
                {t('Left-handed')}
              </button>
            </>
          )}
          {!laneMode && (
            <span className="instrument-size" role="group" aria-label={t('Notes size')}>
              {textMode && <span>{t('Notes')}</span>}
              <button
                className="karaoke-button"
                aria-label={textMode ? t('Smaller notes') : t('Smaller text')}
                disabled={settings.size === 0}
                onClick={() =>
                  change({ ...settings, size: (settings.size - 1) as InstrumentSettings['size'] })
                }
              >
                <Minus size={20} />
              </button>
              <button
                className="karaoke-button"
                aria-label={textMode ? t('Larger notes') : t('Larger text')}
                disabled={settings.size === 2}
                onClick={() =>
                  change({ ...settings, size: (settings.size + 1) as InstrumentSettings['size'] })
                }
              >
                <Plus size={20} />
              </button>
            </span>
          )}
          <FretboardToggle plain doc={doc} track={trackId} />
          {timed.length > 0 && !chordsMode && (
            <button
              className={`karaoke-button${settings.lyrics ? ' active' : ''}`}
              aria-label={settings.lyrics ? t('Hide the lyrics line') : t('Show the lyrics line')}
              onClick={() => change({ ...settings, lyrics: !settings.lyrics })}
            >
              <Type size={20} />
            </button>
          )}
          {!laneMode && (
            <button
              className="karaoke-button"
              aria-label={settings.theme === 'dark' ? t('Light background') : t('Dark background')}
              onClick={() =>
                change({
                  ...settings,
                  theme: settings.theme === 'dark' ? 'light' : 'dark',
                  themeChosen: true,
                })
              }
            >
              {settings.theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
            </button>
          )}
          <button className="karaoke-button bar-close" aria-label={t('Close')} onClick={onClose}>
            <X size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

type Bar = { index: number; total: number; section: string };
type SheetProps = {
  doc: ScoreDocument;
  /** Tracks drawn one below the other. */
  tracks: number[];
  /** Only these written bars (1-based), e.g. a solo; all bars without it. */
  range?: { start: number; count: number };
  /** The solo track among `tracks`, pale outside the taken-over solos. */
  stack?: SoloStack | null;
  settings: InstrumentSettings;
  scoreTime: number;
  className?: string;
  onBar?: (bar: Bar | null) => void;
  onNoTab?: (noTab: boolean) => void;
  onError?: (error: string) => void;
  /**
   * Set for a sheet inside the lyrics (no scrolling of its own): while true, the row at the cursor
   * is kept in the middle of the lyrics that scroll around it.
   */
  follow?: boolean;
};

/** Notes drawn page by page by alphaTab, following the score time with a cursor. */
function NotesSheet({
  doc,
  tracks: trackIds,
  range,
  stack = null,
  settings,
  scoreTime,
  className = '',
  follow,
  ...rest
}: SheetProps) {
  const inline = follow !== undefined;
  const following = useRef({ on: false, row: NaN });
  useEffect(() => {
    // Coming into the solo: bring the cursor's row into view with the next update.
    following.current = { on: !!follow, row: NaN };
  }, [follow]);
  const host = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const sync = useRef<(seconds: number) => void>(() => {});
  const timeRef = useRef(scoreTime);
  const callbacks = useRef(rest);
  useEffect(() => {
    timeRef.current = scoreTime;
    callbacks.current = rest;
  });
  const trackKey = trackIds.join(',') + (stack ? `|${stack.bright.join(',')}` : '');

  useEffect(() => {
    let disposed = false,
      frame = 0,
      loaded = false,
      api: AlphaTabApi | null = null;
    void import('@coderline/alphatab')
      .then(async (at) => {
        if (disposed || !host.current || !viewport.current) return;
        callbacks.current.onError?.('');
        callbacks.current.onNoTab?.(false);
        callbacks.current.onBar?.(null);
        const gp = !!doc.gp && !doc.edited;
        // Without the score file only one track can be drawn; then the last one (the solo).
        let notes = doc.notes.filter((n) => n.track === trackIds[trackIds.length - 1]);
        if (!gp && settings.staff !== 'score') {
          if (notes.some((n) => !n.position)) notes = (await assignFingerings(notes)).notes;
          if (disposed || !host.current) return;
          // Each additional guitar is its own line; the full screen shows the main one.
          const first = Math.min(...notes.flatMap((n) => (n.position ? [n.position.voice] : [1])));
          notes = notes.filter((n) => !n.position || n.position.voice === first);
        }
        viewport.current.scrollTop = 0;
        const instance = new at.AlphaTabApi(host.current, {
          core: { useWorkers: false, fontDirectory: '/fonts/' },
          display: {
            layoutMode: at.LayoutMode.Page,
            staveProfile:
              settings.staff === 'score'
                ? at.StaveProfile.Score
                : settings.staff === 'tab'
                  ? at.StaveProfile.Tab
                  : at.StaveProfile.ScoreTab,
            scale: SCALES[settings.size],
            padding: [16, 16, 16, 16],
            ...(range ? { startBar: range.start, barCount: range.count } : {}),
            resources: settings.theme === 'dark' ? DARK_NOTATION : LIGHT_NOTATION,
          },
          player: {
            playerMode: at.PlayerMode.EnabledExternalMedia,
            enableCursor: true,
            enableElementHighlighting: true,
            enableUserInteraction: false,
            scrollElement: viewport.current,
            scrollMode: inline ? at.ScrollMode.Off : at.ScrollMode.Continuous,
            scrollOffsetY: -40,
          },
          notation: {
            elements: new Map(
              [
                at.NotationElement.ScoreTitle,
                at.NotationElement.ScoreSubTitle,
                at.NotationElement.ScoreArtist,
                at.NotationElement.ScoreAlbum,
                at.NotationElement.ScoreWords,
                at.NotationElement.ScoreMusic,
                at.NotationElement.ScoreWordsAndMusic,
                at.NotationElement.ScoreCopyright,
              ].map((element) => [element, false]),
            ),
          },
        } as ConstructorParameters<typeof at.AlphaTabApi>[1]);
        api = instance;
        let shownBar = -1;
        /** The bar at the cursor and the latest section mark up to it, for the header. */
        const showBar = () => {
          const bars = instance.score?.masterBars ?? [];
          const tick = instance.tickPosition;
          let index = bars.findIndex((m) => tick >= m.start && tick < m.start + m.calculateDuration());
          if (index < 0) index = tick > 0 && bars.length ? bars.length - 1 : 0;
          if (index === shownBar || !bars.length) return;
          shownBar = index;
          let section = '';
          for (let i = index; i >= 0 && !section; i--) section = bars[i].section?.text ?? '';
          callbacks.current.onBar?.({ index: index + 1, total: bars.length, section });
        };
        /** Inside the lyrics: scroll them so that a new row at the cursor sits in the middle. */
        const followCursor = () => {
          const cursor = host.current?.querySelector<HTMLElement>('.at-cursor-bar');
          if (!cursor || !host.current) return;
          const row = Math.round(
            cursor.getBoundingClientRect().top - host.current.getBoundingClientRect().top,
          );
          if (row === following.current.row) return;
          following.current.row = row;
          cursor.scrollIntoView({ block: 'center', behavior: 'smooth' });
        };
        const update = (seconds: number) => {
          if (disposed || !loaded) return;
          instance.timePosition = Math.max(0, seconds) * 1000;
          showBar();
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            if (disposed) return;
            if (!inline) instance.scrollToCursor();
            else if (following.current.on) followCursor();
          });
        };
        sync.current = update;
        instance.error.on((e) => {
          if (!disposed) callbacks.current.onError?.(String(e));
        });
        instance.midiLoaded.on(() => {
          loaded = true;
          update(timeRef.current);
        });
        instance.renderFinished.on(() => update(timeRef.current));
        // A track without strings (keys, vocals, some exports) has no tablature; alphaTab then
        // finds no staff to draw for "Tab" and fails, so such a track shows its notes instead.
        instance.scoreLoaded.on((score) => {
          if (stack) paleSoloBars(at, score, stack, settings.theme === 'dark');
          if (settings.staff === 'score') return;
          const staves = score.tracks.flatMap((item) => item.staves);
          if (staves.some((staff) => staff.showTablature && staff.tuning.length > 0)) return;
          callbacks.current.onNoTab?.(true);
          instance.settings.display.staveProfile = at.StaveProfile.Score;
          instance.updateSettings();
        });
        if (gp) instance.load(new Uint8Array(doc.gp!), trackIds);
        else instance.tex(notationTex(notes, doc.bpm, doc.duration, settings.staff !== 'score'));
      })
      .catch((e) => {
        if (!disposed) callbacks.current.onError?.(String(e));
      });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      sync.current = () => {};
      api?.destroy();
    };
    // The time and the callbacks are read through refs; a new render needs only these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, trackKey, range?.start, range?.count, settings.staff, settings.size, settings.theme, inline]);

  useEffect(() => {
    sync.current(scoreTime);
  }, [scoreTime]);

  return (
    <div className={`instrument-sheet ${className}`} ref={viewport}>
      <div ref={host} />
    </div>
  );
}
