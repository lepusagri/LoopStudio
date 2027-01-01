import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Info } from 'lucide-react';
import { chordIndexAt, chordName, chordsOfScore, type ChordEvent } from './chords';
import { Neck, placeKey } from './FretNeck';
import { guitarProSections } from './guitarPro';
import { isActive, type Note } from './music';
import { trackNotes } from './NoteLane';
import type { ScoreDocument } from './ScoreStudio';
import { backingChords, pitchedNotes } from './scoreKey';
import { scoreBars } from './ScoreSongSync';
import { fretWindow, type SongKey } from './soloPosition';
import {
  barIndexAt,
  guessSoloTrack,
  sectionName,
  soloSetup,
  SOLO_DEFAULTS,
  type BarRun,
} from './soloSections';
import {
  chordsWithin,
  degreeName,
  foreignChord,
  INTERVAL_NAMES,
  keyName,
  keyRuns,
  keysOfBars,
  manualKey,
  notesWithin,
  progressions,
  runTimes,
  scaleName,
  soloScales,
  songSections,
  spell,
  targetNotes,
  tonicName,
  withKey,
  writtenSections,
  type Passage,
  type SectionKey,
  type SongSection,
} from './songTheory';
import { locale, t } from './i18n';

type Props = {
  doc: ScoreDocument;
  /** Position in score seconds. */
  time: number;
  /** Transposition of the playback; everything is named as it sounds. */
  semitones?: number;
  leftHanded: boolean;
  /** The switch to the other view of the fretboard. */
  views: ReactNode;
  /** Jumps to a time in the score. */
  onSeek?: (scoreTime: number) => void;
  /** Saves keys set by hand; without it they can only be read. */
  onKeys?: (keys: SectionKey[] | undefined) => void;
};

const mod12 = (value: number) => ((value % 12) + 12) % 12;
const list = (items: string[]) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(items);
const barsText = (run: BarRun) =>
  run.from === run.to
    ? t('Bar {bar}', { bar: run.from })
    : t('Bars {from}–{to}', { from: run.from, to: run.to });
const inRun = (bar: number, run: BarRun) => bar >= run.from && bar <= run.to;
/** Two keys this close to each other are both named. */
const CLOSE = 0.1;

/** A value worked out in the background; `fallback` until it is there, or when it fails. */
function useLoaded<T>(load: () => Promise<T> | null, fallback: T, source: unknown): T {
  const [result, setResult] = useState<{ source: unknown; value: T } | null>(null);
  useEffect(() => {
    let live = true;
    load()?.then(
      (value) => live && setResult({ source, value }),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // `source` stands for everything `load` uses.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);
  return result && result.source === source ? result.value : fallback;
}

const NO_NAMES = new Map<number, string>();

/** Everything as it sounds: moved by the transposition of the playback. */
const moveKey = <T extends SongKey>(key: T, by: number): T => ({ ...key, root: mod12(key.root + by) });
const moveChords = (chords: ChordEvent[], by: number) =>
  by
    ? chords.map((chord) => ({
        ...chord,
        root: mod12(chord.root + by),
        ...(chord.bass === undefined ? {} : { bass: mod12(chord.bass + by) }),
      }))
    : chords;
const moveNotes = (notes: Note[], by: number) =>
  by ? notes.map((note) => ({ ...note, midi: note.midi + by })) : notes;

/**
 * What the song is made of, under the notes in the practice view: the key of the section, the
 * chords as degrees, and the scale of the solo on the neck. Follows the playback.
 */
export function SongAnalysis({ doc, time, semitones = 0, leftHanded, views, onSeek, onKeys }: Props) {
  const by = Math.round(semitones);
  const [details, setDetails] = useState(false);
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const names = useLoaded(() => (doc.gp ? guitarProSections(doc.gp) : null), NO_NAMES, doc.gp);
  const setup = useMemo(() => {
    if (doc.solo) return doc.solo;
    const track = guessSoloTrack(doc);
    return track === null ? null : soloSetup(doc, track, SOLO_DEFAULTS);
  }, [doc]);
  const chords = useMemo(
    () => moveChords(setup ? backingChords(doc, setup.track) : chordsOfScore(doc, { bassRoots: true }), by),
    [doc, setup, by],
  );
  const notes = useMemo(() => moveNotes(pitchedNotes(doc), by), [doc, by]);
  const sections = useMemo(
    () =>
      songSections(
        writtenSections(bars, names),
        keyRuns(chords, bars, doc.duration),
        (setup?.sections ?? []).map((item) => ({
          from: item.from,
          to: item.to,
          name: sectionName(setup!, item),
        })),
      ),
    [bars, names, chords, setup, doc.duration],
  );
  const keys = useMemo(
    () =>
      sections.map((section) => {
        const ranked = keysOfBars(notes, chords, bars, section, doc.duration);
        const set = manualKey(doc.keys, section);
        const manual = set && moveKey(set, by);
        const auto = section.solo && doc.solo?.key ? moveKey(doc.solo.key, by) : (ranked[0] ?? null);
        return { ranked, auto, manual, key: manual ?? auto };
      }),
    [sections, notes, chords, bars, doc, by],
  );

  const message = !bars.length
    ? t('This score has no bar data, so it cannot be analysed.')
    : !chords.length
      ? t('No chords were found in these notes, so there is no key.')
      : '';
  if (message || !sections.length)
    return (
      <>
        <div className="fret-head">{views}</div>
        <p className="analysis-hint">{message}</p>
      </>
    );

  const bar = Math.max(1, barIndexAt(bars, time) + 1);
  // A solo inside a longer section counts as the place to be.
  const index = sections.reduce((found, item, i) => (inRun(bar, item) ? i : found), 0);
  const section = sections[index];
  const { key, auto, manual, ranked } = keys[index];
  const home = keys[0].key;
  const solos = sections.flatMap((item, i) => (item.solo ? [i] : []));
  // The solo playing, else the next one.
  const solo = solos.find((i) => sections[i].to >= bar) ?? solos[solos.length - 1];

  const remark = () => {
    if (manual) return t('Key set by hand');
    const second = ranked[1];
    if (second && ranked[0].fit - second.fit < CLOSE)
      return t('Not clear-cut, {key} is possible too', { key: keyName(second) });
    if (!key || !home || (key.root === home.root && key.minor === home.minor)) return '';
    const from = sections[0].name;
    if (key.minor === home.minor) {
      const up = mod12(key.root - home.root);
      return up <= 6
        ? t('{n} semitones higher than {section}', { n: up, section: from })
        : t('{n} semitones lower than {section}', { n: 12 - up, section: from });
    }
    const relative = mod12(key.root - home.root) === (home.minor ? 3 : 9);
    return relative ? t('Relative key of {key}, same notes', { key: keyName(home) }) : '';
  };

  return (
    <div className={`song-analysis${details ? ' detailed' : ''}`}>
      <div className="fret-head">
        {views}
        <span className="theory-key">
          <strong>{key ? keyName(key) : '–'}</strong>
          <small>{[section.name, remark()].filter(Boolean).join(' · ')}</small>
        </span>
        <button
          type="button"
          className={`solo-chip icon-only${details ? ' on' : ''}`}
          aria-expanded={details}
          aria-label={t('Why and details')}
          title={t('Why and details')}
          onClick={() => setDetails(!details)}
        >
          <Info size={16} aria-hidden="true" />
        </button>
      </div>
      {sections.length > 1 && (
        <Chips
          label={t('Sections')}
          items={sections.map((item, i) => ({
            id: `${item.from}-${item.to}-${item.name}`,
            text: item.name,
            small: keys[i].key ? keyName(keys[i].key!) : '',
            on: i === index,
            time: runTimes(bars, item, doc.duration).start,
          }))}
          onSeek={onSeek}
        />
      )}
      {key && (
        <Progression
          doc={doc}
          bars={bars}
          chords={chords}
          section={section}
          songKey={key}
          bar={bar}
          time={time}
          details={details}
          onSeek={onSeek}
        />
      )}
      {details && onKeys && (
        <label className="theory-set">
          {t('Key of {section}', { section: section.name })}
          <select
            value={manual ? `${manual.root}${manual.minor ? 'm' : ''}` : ''}
            onChange={(event) => {
              const { value } = event.target;
              const chosen = value ? { root: parseInt(value, 10), minor: value.endsWith('m') } : null;
              onKeys(withKey(doc.keys, section, chosen && moveKey(chosen, -by)));
            }}
          >
            <option value="">{auto ? t('Automatic ({key})', { key: keyName(auto) }) : t('Automatic')}</option>
            {[false, true].flatMap((minor) =>
              Array.from({ length: 12 }, (_, root) => (
                <option key={`${root}${minor}`} value={`${root}${minor ? 'm' : ''}`}>
                  {keyName({ root, minor })}
                </option>
              )),
            )}
          </select>
        </label>
      )}
      {solo !== undefined && setup && keys[solo].key ? (
        <SoloScales
          key={`${sections[solo].from}-${sections[solo].to}`}
          doc={doc}
          track={setup.track}
          by={by}
          section={sections[solo]}
          chords={chords}
          songKey={keys[solo].key}
          bar={bar}
          time={time}
          leftHanded={leftHanded}
          details={details}
          onSeek={onSeek}
        />
      ) : (
        <p className="analysis-hint">
          {t('No solo is marked yet. Choose the solo track under Score › Solo sections.')}
        </p>
      )}
    </div>
  );
}

type Chip = { id: string; text: string; small: string; on: boolean; time: number };

/** One line of places in the song; the current one stays in view. */
function Chips({ label, items, onSeek }: { label: string; items: Chip[]; onSeek?: (time: number) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const current = items.findIndex((item) => item.on);
  useEffect(() => {
    const chip = row.current?.children[current] as HTMLElement | undefined;
    // Only this row scrolls, never the page.
    if (chip && row.current) row.current.scrollLeft = chip.offsetLeft - 40;
  }, [current]);
  return (
    <div className="theory-chips" role="group" aria-label={label} ref={row}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-current={item.on || undefined}
          disabled={!onSeek}
          onClick={() => onSeek?.(item.time)}
        >
          <b>{item.text}</b> <small>{item.small}</small>
        </button>
      ))}
    </div>
  );
}

/** The bars of a section in lines of eight (four on narrow screens); the current line is shown. */
const LINE = 8;

function Progression({
  doc,
  bars,
  chords,
  section,
  songKey,
  bar,
  time,
  details,
  onSeek,
}: {
  doc: ScoreDocument;
  bars: { time: number; bar: number }[];
  chords: ChordEvent[];
  section: SongSection;
  songKey: SongKey;
  bar: number;
  time: number;
  details: boolean;
  onSeek?: (scoreTime: number) => void;
}) {
  const first = section.from + Math.floor((bar - section.from) / LINE) * LINE;
  const cells = useMemo(
    () =>
      Array.from({ length: Math.min(LINE, section.to - first + 1) }, (_, i) => {
        const { start, end } = runTimes(bars, { from: first + i, to: first + i }, doc.duration);
        return { bar: first + i, start, chords: chordsWithin(chords, start, end) };
      }),
    [first, section.to, bars, chords, doc.duration],
  );
  const facts = useMemo(() => {
    const { start, end } = runTimes(bars, section, doc.duration);
    const own = chordsWithin(chords, start, end);
    const foreign = new Map<string, { tones: string[]; why: string }>();
    for (const chord of own) {
      const found = foreignChord(chord, songKey);
      if (found) foreign.set(chordName(chord), found);
    }
    return { patterns: progressions(own.map((chord) => degreeName(chord, songKey))), foreign };
  }, [bars, section, doc.duration, chords, songKey]);
  const now = chords[chordIndexAt(chords, time)];
  return (
    <>
      <div
        className="theory-chords"
        role="group"
        aria-label={t('Chords of {section}', { section: section.name })}
        data-half={bar - first >= LINE / 2 ? 2 : 1}
      >
        {cells.map((cell) => (
          <button
            key={cell.bar}
            type="button"
            disabled={!onSeek}
            className={cell.bar === bar ? 'now' : ''}
            title={t('Jump to bar {bar}', { bar: cell.bar })}
            onClick={() => onSeek?.(cell.start)}
          >
            <small>{cell.bar}</small>
            {cell.chords.map((chord) => (
              <span
                key={chord.time}
                className={`${facts.foreign.has(chordName(chord)) ? 'foreign' : ''}${cell.bar === bar && chordName(chord) === (now && chordName(now)) ? ' on' : ''}`}
              >
                <b>{chordName(chord)}</b>
                <i>{degreeName(chord, songKey)}</i>
              </span>
            ))}
          </button>
        ))}
      </div>
      {details && (
        <ul className="theory-facts">
          {facts.patterns.map((item) => (
            <li key={item.degrees}>
              <b>{item.degrees}</b>
              {item.count > 1 ? ` (${item.count}×)` : ''}: {item.name}
            </li>
          ))}
          {[...facts.foreign].map(([name, item]) => (
            <li key={name}>
              <b>{name}</b>{' '}
              {t('with {tones}, not in {key}: {why}', {
                tones: list(item.tones),
                key: keyName(songKey),
                why: item.why,
              })}
            </li>
          ))}
          {!facts.foreign.size && <li>{t('All chords belong to the key.')}</li>}
        </ul>
      )}
    </>
  );
}

function SoloScales({
  doc,
  track,
  by,
  section,
  chords,
  songKey,
  bar,
  time,
  leftHanded,
  details,
  onSeek,
}: {
  doc: ScoreDocument;
  track: number;
  by: number;
  section: SongSection;
  chords: ChordEvent[];
  songKey: SongKey;
  bar: number;
  time: number;
  leftHanded: boolean;
  details: boolean;
  onSeek?: (scoreTime: number) => void;
}) {
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const stored = useMemo(() => doc.notes.filter((note) => note.track === track), [doc.notes, track]);
  // With bends and places on the neck where the file has them, or a worked out fingering.
  const placed: Note[] = useLoaded(() => trackNotes(doc, track), stored, stored);
  const { start, end } = runTimes(bars, section, doc.duration);
  const own = useMemo(() => moveNotes(notesWithin(placed, start, end), by), [placed, start, end, by]);
  const passages = useMemo(
    () => soloScales(own, chords, bars, section, songKey, doc.duration),
    [own, chords, bars, section, songKey, doc.duration],
  );
  const targets = useMemo(
    () => targetNotes(own, chords, bars, section, doc.duration),
    [own, chords, bars, section, doc.duration],
  );
  // Before the solo its first passage, to get ready.
  const passage =
    passages.find((item) => inRun(bar, item)) ?? passages[bar > section.to ? passages.length - 1 : 0];
  const inPassage = useMemo(() => {
    if (!passage) return [];
    const span = runTimes(bars, passage, doc.duration);
    return notesWithin(own, span.start, span.end);
  }, [passage, bars, own, doc.duration]);
  if (!passage) return <p className="analysis-hint">{t('The solo track has no notes here.')}</p>;

  const full = (item: Passage) =>
    t('{root} {scale}', { root: tonicName(songKey), scale: scaleName(item.scale.id) });
  const name = (step: number) => spell(songKey.root + step, songKey);
  const telling = passage.scale.telling;
  const evidence = () => {
    const lines: string[] = [];
    const proof = telling.filter((step) => !passage.missing.includes(step));
    if (proof.length)
      lines.push(
        t('What speaks for it: {tones}.', {
          tones: list(proof.map((step) => `${name(step)} (${INTERVAL_NAMES[step]})`)),
        }),
      );
    if (passage.outside.length)
      lines.push(t('Played outside the scale: {tones}.', { tones: list(passage.outside.map(name)) }));
    if (details && passage.missing.length)
      lines.push(t('Not played: {tones}.', { tones: list(passage.missing.map(name)) }));
    const others = passage.fits.filter((scale) => scale !== passage.scale);
    if (others.length)
      lines.push(
        t('The notes also fit {scales}.', { scales: list(others.map((scale) => scaleName(scale.id))) }),
      );
    if (passage.decided && passage.fits[0] !== passage.scale)
      lines.push(t('The backing points to {scale}.', { scale: scaleName(passage.fits[0].id) }));
    return lines.join(' ');
  };
  const highest = Math.max(...passage.shares);

  return (
    <>
      <p className="theory-scale">
        <strong>{full(passage)}</strong>{' '}
        <small>
          <span>{section.name}, </span>
          {barsText(passage)}
        </small>
      </p>
      <p className="theory-why">{evidence()}</p>
      {details && passages.length > 1 && (
        <Chips
          label={section.name}
          items={passages.map((item) => ({
            id: String(item.from),
            text: full(item),
            small: barsText(item),
            on: item === passage,
            time: runTimes(bars, item, doc.duration).start,
          }))}
          onSeek={onSeek}
        />
      )}
      <ScaleNeck
        notes={inPassage}
        by={by}
        passage={passage}
        songKey={songKey}
        time={time}
        name={name}
        leftHanded={leftHanded}
        title={t('Fretboard with the tones of {scale}', { scale: full(passage) })}
      />
      {details && (
        <>
          <p className="theory-key-colours">
            <span className="root">{t('Root')}</span>
            {telling.length > 0 && <span className="telling">{t('Telling tone')}</span>}
            <span className="played">{t('Other tone played')}</span>
            <span className="ghost">{t('In the scale, not played here')}</span>
          </p>
          <div className="theory-steps">
            {passage.shares.map((share, step) => (
              <div
                key={step}
                className={`${step === 0 ? 'root' : telling.includes(step) ? 'telling' : ''}${share ? '' : ' silent'}`}
              >
                <span>
                  <i style={{ height: `${(share / (highest || 1)) * 100}%` }} />
                </span>
                <b>{name(step)}</b>
                <small>{INTERVAL_NAMES[step]}</small>
              </div>
            ))}
          </div>
          <p className="analysis-hint">
            {t('The bars show how long each tone sounds.')}{' '}
            {targets.changes > 0 &&
              t(
                '{section} meets {tones} of {changes} new chords on one of their tones, {thirds} of them on the third.',
                {
                  section: section.name,
                  tones: targets.tones,
                  changes: targets.changes,
                  thirds: targets.thirds,
                },
              )}
          </p>
        </>
      )}
    </>
  );
}

function ScaleNeck({
  notes,
  by,
  passage,
  songKey,
  time,
  name,
  leftHanded,
  title,
}: {
  notes: Note[];
  by: number;
  passage: Passage;
  songKey: SongKey;
  time: number;
  name: (step: number) => string;
  leftHanded: boolean;
  title: string;
}) {
  const neck = useMemo(() => {
    const places = notes.flatMap((note) => (note.position ? [note.position] : []));
    if (!places.length) return null;
    const strings = places[0].tuning.map((open) => open + places[0].capo + by);
    const played = new Set(places.map(placeKey));
    const { from, to } = fretWindow(places);
    const spots = strings
      .flatMap((open, string) =>
        Array.from({ length: to - from + 1 }, (_, i) => {
          const spot = { string, fret: from + i };
          return { spot, step: mod12(open + spot.fret - songKey.root), hit: played.has(placeKey(spot)) };
        }),
      )
      .filter((item) => item.hit || passage.scale.steps.includes(item.step));
    return { strings, from, to, spots };
  }, [notes, by, passage, songKey]);
  if (!neck) return null;
  const sounding = new Set(
    notes.flatMap((note) => (note.position && isActive(note, time) ? [placeKey(note.position)] : [])),
  );
  return (
    <div className="theory-neck">
      <Neck
        strings={neck.strings.map((open) => name(mod12(open - songKey.root)))}
        from={neck.from}
        to={neck.to}
        leftHanded={leftHanded}
        zone={null}
        strip={[]}
        title={title}
      >
        {(draw) =>
          neck.spots.map(({ spot, step, hit }) =>
            draw(
              spot,
              name(step),
              `${hit ? 'played' : 'ghost'} ${step === 0 ? 'root' : passage.scale.telling.includes(step) ? 'tone' : 'other'}${sounding.has(placeKey(spot)) ? ' now' : ''}`,
            ),
          )
        }
      </Neck>
    </div>
  );
}
