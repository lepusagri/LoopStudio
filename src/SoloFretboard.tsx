import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Grid3x3, SlidersHorizontal } from 'lucide-react';
import { chordName, chordTones, type ChordEvent } from './chords';
import { assignFingerings } from './fingering';
import { Neck, placeKey } from './FretNeck';
import { isActive, noteName, type FretPosition, type Note } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { backingChords, estimatedKey } from './scoreKey';
import { scoreBars } from './ScoreSongSync';
import { barIndexAt, soloAt, takenSections, useSoloPrefs, type BarRun } from './soloSections';
import { SongAnalysis } from './SongAnalysis';
import { manualKey, type SectionKey } from './songTheory';
import {
  cagedShape,
  cagedShapes,
  chordUnder,
  fretWindow,
  intervalName,
  kingBox,
  pentatonicBox,
  pentatonicBoxes,
  pentatonicRoot,
  type Spot,
} from './soloPosition';
import { t } from './i18n';

/** How this device shows the fretboard under the notes. */
export type FretboardPrefs = {
  on: boolean;
  label: 'interval' | 'name' | 'fret';
  /** What stands faintly behind the notes of the solo. */
  back: 'none' | 'caged' | 'box' | 'chord';
  whole: boolean;
  leftHanded: boolean;
  /** The notes of the bar, or what the song is made of. */
  view: 'bar' | 'song';
};
const KEY = 'loopstudio.soloFretboard';
const DEFAULTS: FretboardPrefs = {
  on: false,
  label: 'interval',
  back: 'caged',
  whole: false,
  leftHanded: false,
  view: 'bar',
};

export function loadFretboardPrefs(): FretboardPrefs {
  try {
    const raw = (JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? {}) as Partial<FretboardPrefs>;
    return {
      on: raw.on === true,
      label: raw.label === 'name' || raw.label === 'fret' ? raw.label : 'interval',
      back: raw.back === 'none' || raw.back === 'box' || raw.back === 'chord' ? raw.back : 'caged',
      whole: raw.whole === true,
      leftHanded: raw.leftHanded === true,
      view: raw.view === 'song' ? 'song' : 'bar',
    };
  } catch {
    return DEFAULTS;
  }
}
const listeners = new Set<(prefs: FretboardPrefs) => void>();
/** Shared by the practice view and the full-screen notes, which are open at the same time. */
function useFretboardPrefs(): [FretboardPrefs, (change: Partial<FretboardPrefs>) => void] {
  const [prefs, setPrefs] = useState(loadFretboardPrefs);
  useEffect(() => {
    listeners.add(setPrefs);
    return () => {
      listeners.delete(setPrefs);
    };
  }, []);
  return [
    prefs,
    (change) => {
      const next = { ...prefs, ...change };
      try {
        localStorage.setItem(KEY, JSON.stringify(next));
      } catch {
        // Without storage the choice lasts for this session only.
      }
      listeners.forEach((listener) => listener(next));
    },
  ];
}

const isDrums = (doc: ScoreDocument, track: number) =>
  !!doc.tracks.find((item) => item.id === track)?.percussion;

/** Shows or hides the fretboard. */
export function FretboardToggle({
  doc,
  track,
  plain,
}: {
  doc: ScoreDocument;
  track: number;
  plain?: boolean;
}) {
  const [prefs, setPrefs] = useFretboardPrefs();
  if (track < 0 || isDrums(doc, track)) return null;
  return (
    <button
      type="button"
      className={
        plain ? `karaoke-button${prefs.on ? ' active' : ''}` : `solo-chip fret-toggle${prefs.on ? ' on' : ''}`
      }
      aria-pressed={prefs.on}
      aria-label={t('Fretboard')}
      title={t('Shows the notes of the bar on the fretboard, as intervals to the chord')}
      onClick={(event) => {
        event.stopPropagation();
        setPrefs({ on: !prefs.on });
      }}
    >
      <Grid3x3 size={plain ? 20 : 16} aria-hidden="true" />
      {!plain && <span>{t('Fretboard')}</span>}
    </button>
  );
}

type Props = {
  doc: ScoreDocument;
  /** The musician's own track; during a taken-over solo the solo track shows instead. */
  track: number;
  /** Position in score seconds. */
  time: number;
  /** Transposition of the playback, for the names of chords and notes. */
  semitones?: number;
  /** Jumps to a time in the score. */
  onSeek?: (scoreTime: number) => void;
  /** Saves keys set by hand; without it they can only be read. */
  onKeys?: (keys: SectionKey[] | undefined) => void;
};

export function SoloFretboard(props: Props) {
  const [prefs, setPrefs] = useFretboardPrefs();
  const [soloPrefs] = useSoloPrefs();
  const { doc, track, time } = props;
  const taken = useMemo(() => takenSections(doc.solo, soloPrefs, track), [doc.solo, soloPrefs, track]);
  if (!prefs.on || track < 0 || isDrums(doc, track)) return null;
  const moment = doc.solo && taken.length ? soloAt(doc, doc.solo, taken, time) : null;
  const shown = moment && moment.phase !== 'warn' ? doc.solo!.track : track;
  const views = (
    <div className="fret-views" role="radiogroup" aria-label={t('Fretboard view')}>
      {(
        [
          ['bar', t('Bar')],
          ['song', t('Song analysis')],
        ] as const
      ).map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={prefs.view === id}
          onClick={() => setPrefs({ view: id })}
        >
          {text}
        </button>
      ))}
    </div>
  );
  return (
    <div className="solo-fretboard" onClick={(event) => event.stopPropagation()}>
      {prefs.view === 'song' ? (
        <SongAnalysis
          doc={doc}
          time={time}
          semitones={props.semitones}
          leftHanded={prefs.leftHanded}
          views={views}
          onSeek={props.onSeek}
          onKeys={props.onKeys}
        />
      ) : (
        <Board key={shown} {...props} track={shown} views={views} />
      )}
    </div>
  );
}

export type Placed = Note & { position: FretPosition };

/** The track's notes with their places on the neck: stored ones, or a suggested fingering. */
export function usePlacedNotes(doc: ScoreDocument, track: number): { notes: Placed[]; status: string } {
  const own = useMemo(() => doc.notes.filter((note) => note.track === track), [doc.notes, track]);
  const complete = !!doc.gp || own.every((note) => note.position);
  const [result, setResult] = useState<{ source: Note[]; notes: Note[]; error: string } | null>(null);
  useEffect(() => {
    if (complete) return;
    let live = true;
    assignFingerings(own).then(
      (value) => live && setResult({ source: own, notes: value.notes, error: '' }),
      (error) => live && setResult({ source: own, notes: own, error: String(error) }),
    );
    return () => {
      live = false;
    };
  }, [own, complete]);
  const current = result?.source === own ? result : null;
  const source = complete ? own : current?.notes;
  const notes = useMemo(() => {
    const placed = (source ?? []).filter((note): note is Placed => !!note.position);
    // A fingering for two guitars: the main one.
    const first = Math.min(...placed.map((note) => note.position.voice));
    return placed.filter((note) => note.position.source !== 'model' || note.position.voice === first);
  }, [source]);
  const status = !complete && !current ? t('Calculating fingering …') : (current?.error ?? '');
  return { notes, status };
}

const spotOf = (note: Placed): Spot => ({ string: note.position.string, fret: note.position.fret });
const barInRun = (bar: number, run: BarRun) => bar >= run.from && bar <= run.to;
/** Bars that share one part of the neck where no solo section says how long the passage is. */
const BLOCK = 4;

function Board({ doc, track, time, semitones = 0, views }: Props & { views: ReactNode }) {
  const [prefs, setPrefs] = useFretboardPrefs();
  const [options, setOptions] = useState(false);
  const { notes, status } = usePlacedNotes(doc, track);
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const chords = useMemo(() => backingChords(doc, track), [doc, track]);
  const position = notes[0]?.position;
  const strings = useMemo(
    () => (position ? position.tuning.map((open) => open + position.capo) : []),
    [position],
  );
  const index = Math.max(0, barIndexAt(bars, time));
  const span = (bar: number) => ({
    start: bars[bar]?.time ?? 0,
    end: bars[bar + 1]?.time ?? doc.duration,
  });
  const inBars = (from: number, to: number) => {
    const start = span(from).start,
      end = span(to).end;
    return notes.filter((note) => note.time >= start - 1e-3 && note.time < end - 1e-3);
  };
  const { start, end } = span(index);
  // The part of the neck stays still over a whole solo, elsewhere over a few bars.
  const section =
    doc.solo?.track === track
      ? doc.solo.sections.find((item) => index + 1 >= item.from && index + 1 <= item.to)
      : undefined;
  // A solo may stand in a key of its own. Set by hand for its bars, for all solos, or estimated.
  const root = useMemo(() => {
    const key =
      (section ? manualKey(doc.keys, section) : doc.keys?.find((item) => barInRun(index + 1, item))) ??
      doc.solo?.key ??
      estimatedKey(doc, chords, section);
    if (!key) return null;
    const own = section
      ? notes.filter((note) => barInRun(barIndexAt(bars, note.time + 1e-3) + 1, section))
      : notes;
    return { key, pentatonic: pentatonicRoot(key, own.length ? own : notes) };
  }, [doc, chords, notes, bars, section, index]);
  const block = Math.floor(index / BLOCK);
  const blockFrom = section ? section.from - 1 : block * BLOCK,
    blockTo = section ? section.to - 1 : blockFrom + BLOCK - 1;
  const zoom = useMemo(() => {
    let window = fretWindow(inBars(blockFrom, blockTo).map(spotOf));
    // A solo over the whole neck: closer in again, a few bars at a time.
    if (window.to - window.from >= 12) {
      const from = block * BLOCK;
      window = fretWindow(inBars(from, from + BLOCK - 1).map(spotOf));
    }
    return window;
    // Follows the block, not every bar in it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, bars, blockFrom, blockTo, block]);
  const highest = useMemo(() => notes.reduce((max, note) => Math.max(max, note.position.fret), 15), [notes]);
  const { from, to } = prefs.whole ? { from: 0, to: highest } : zoom;

  const inBar = useMemo(
    () => inBars(index, index),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, bars, index],
  );
  const chord = chordUnder(chords, Math.max(time, start), 0);
  const barChords = [
    ...new Set(
      [
        chordUnder(chords, start),
        ...chords.filter((item) => item.time > start + 0.03 && item.time < end - 0.03),
      ].filter((item): item is ChordEvent => !!item),
    ),
  ];
  const boxes = useMemo(() => (root ? pentatonicBoxes(root.pentatonic, strings) : []), [root, strings]);
  const where = useMemo(() => {
    const spots = inBar.map(spotOf);
    return {
      box: pentatonicBox(spots, boxes),
      king: root ? kingBox(spots, root.key.root, strings) : null,
    };
  }, [inBar, boxes, root, strings]);
  const shapes = useMemo(() => (chord ? cagedShapes(chord.root, strings) : []), [chord, strings]);
  const shape = useMemo(
    () =>
      cagedShape(
        inBar.filter((note) => chordUnder(chords, note.time)?.time === chord?.time).map(spotOf),
        shapes,
      ),
    [inBar, chords, chord, shapes],
  );
  const bb = where.king?.king === 'B.B. King' ? where.king : null;
  const boxZone = where.king ?? where.box;

  const label = (note: Pick<Note, 'midi'>, spot: Spot, under: ChordEvent | null) =>
    prefs.label === 'fret'
      ? String(spot.fret)
      : prefs.label === 'interval' && under
        ? intervalName(note.midi, under)
        : noteName(note.midi + Math.round(semitones));
  const kind = (midi: number, under: ChordEvent | null) => {
    if (!under) return 'other';
    const step = (((midi - under.root) % 12) + 12) % 12;
    return step === 0 ? 'root' : chordTones(under).includes(step) ? 'tone' : 'other';
  };

  // A place played more than once in the bar shows the note that sounds or comes next.
  const dots = new Map<string, Placed>();
  for (const note of inBar) {
    const key = placeKey(note.position);
    const before = dots.get(key);
    if (!before || before.time + before.duration <= time) dots.set(key, note);
  }
  // Towards the end of the bar, or in an empty one: where the next bar starts.
  const upcoming =
    !inBar.length || time > end - (end - start) / 4
      ? notes.find((note) => note.time >= end - 1e-3 && note.time < span(index + 1).end - 1e-3)
      : undefined;
  const ghosts: Spot[] = [];
  const zone = prefs.back === 'caged' ? shape : prefs.back === 'box' ? boxZone : null;
  if (prefs.back === 'box') ghosts.push(...(boxZone?.spots ?? []));
  else if (chord && (prefs.back === 'chord' || (prefs.back === 'caged' && shape))) {
    const range = zone ?? { from: 0, to: 99 };
    strings.forEach((open, string) => {
      for (let fret = Math.max(from, range.from); fret <= Math.min(to, range.to); fret++)
        if (kind(open + fret, chord) !== 'other') ghosts.push({ string, fret });
    });
  }

  const strip =
    prefs.back === 'box'
      ? [
          ...boxes
            .filter((box) => !bb || box.to < bb.from || box.from > bb.to)
            .map((box) => ({
              from: box.from,
              to: box.to,
              name: String(box.box),
              hit: !bb && box === where.box,
            })),
          ...(bb ? [{ from: bb.from, to: bb.to, name: 'B.B.', hit: true }] : []),
        ].sort((a, b) => a.from - b.from)
      : shapes.map((item) => ({ from: item.from, to: item.to, name: item.name, hit: item === shape }));

  const choice = <T extends string>(
    name: string,
    value: T,
    items: [T, string][],
    pick: (value: T) => void,
  ) => (
    <div className="fret-choice" role="radiogroup" aria-label={name}>
      <span>{name}</span>
      {items.map(([id, text]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          className={value === id ? 'active' : ''}
          onClick={() => pick(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <div className="fret-head">
        {views}
        <span className="fret-chords">
          {barChords.map((item) => (
            <strong key={item.time} className={item.time === chord?.time ? 'on' : ''}>
              {chordName(item, semitones)}
            </strong>
          ))}
          {bars.length > 0 && <small>{t('Bar {bar}', { bar: index + 1 })}</small>}
        </span>
        <span className="fret-where">
          {shapes.length > 0 && (
            <span>
              CAGED <b>{shape ? t('{name} shape', { name: shape.name }) : '–'}</b>
            </span>
          )}
          {boxes.length > 0 && root && (
            <span>
              {t('Box')}{' '}
              <b>
                {bb
                  ? bb.king
                  : where.box
                    ? `${where.box.box} · ${chordName({ root: root.pentatonic, suffix: 'm' }, semitones)}${where.king ? ` · ${where.king.king}` : ''}`
                    : inBar.length
                      ? t('none clearly')
                      : '–'}
              </b>
            </span>
          )}
        </span>
        <button
          type="button"
          className={`solo-chip icon-only${options ? ' on' : ''}`}
          aria-expanded={options}
          aria-label={t('Fretboard display')}
          title={t('Fretboard display')}
          onClick={() => setOptions(!options)}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </button>
      </div>
      {options && (
        <div className="fret-options">
          {choice(
            t('Labels'),
            prefs.label,
            [
              ['interval', t('Intervals')],
              ['name', t('Note names')],
              ['fret', t('Frets')],
            ],
            (value) => setPrefs({ label: value }),
          )}
          {choice(
            t('Behind the notes'),
            prefs.back,
            [
              ['none', t('Nothing')],
              ['caged', 'CAGED'],
              ['box', t('Box')],
              ['chord', t('All chord tones')],
            ],
            (value) => setPrefs({ back: value }),
          )}
          {choice(
            t('Neck'),
            prefs.whole ? 'whole' : 'part',
            [
              ['part', t('Close-up')],
              ['whole', t('Whole neck')],
            ],
            (value) => setPrefs({ whole: value === 'whole' }),
          )}
          <label className="checkbox">
            <input
              type="checkbox"
              checked={prefs.leftHanded}
              onChange={(event) => setPrefs({ leftHanded: event.target.checked })}
            />{' '}
            {t('Left-handed')}
          </label>
        </div>
      )}
      {status && (
        <p role="status" className="analysis-hint">
          {status}
        </p>
      )}
      {!status && !notes.length && (
        <p className="analysis-hint">{t('This track has no notes with a place on the fretboard.')}</p>
      )}
      {strings.length > 0 && (
        <Neck
          strings={strings.map((open) => noteName(open + Math.round(semitones)))}
          from={from}
          to={to}
          leftHanded={prefs.leftHanded}
          zone={zone}
          strip={strip}
        >
          {(draw) => (
            <>
              {ghosts
                .filter(
                  (spot) =>
                    !dots.has(placeKey(spot)) &&
                    spot.fret >= from &&
                    spot.fret <= to &&
                    !(upcoming && placeKey(upcoming.position) === placeKey(spot)),
                )
                .map((spot) => {
                  const midi = strings[spot.string] + spot.fret;
                  return draw(spot, label({ midi }, spot, chord), `ghost ${kind(midi, chord)}`);
                })}
              {upcoming &&
                !dots.has(placeKey(upcoming.position)) &&
                draw(
                  upcoming.position,
                  label(upcoming, upcoming.position, chordUnder(chords, upcoming.time)),
                  `next ${kind(upcoming.midi, chordUnder(chords, upcoming.time))}`,
                )}
              {[...dots.values()]
                .sort((a, b) => +isActive(a, time) - +isActive(b, time))
                .map((note) => {
                  const under = chordUnder(chords, note.time);
                  const state = isActive(note, time)
                    ? ' now'
                    : note.time + note.duration <= time
                      ? ' past'
                      : '';
                  return draw(
                    note.position,
                    label(note, note.position, under),
                    `${kind(note.midi, under)}${state}`,
                  );
                })}
            </>
          )}
        </Neck>
      )}
    </>
  );
}
