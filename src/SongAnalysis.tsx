import { useEffect, useMemo, useState } from 'react';
import { chordName, chordsOfScore, type ChordEvent } from './chords';
import { guitarProSections } from './guitarPro';
import type { Note } from './music';
import { trackNotes } from './NoteLane';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import type { ScoreDocument } from './ScoreStudio';
import { scoreBars } from './ScoreSongSync';
import { backingChords, Neck, pitchedNotes, useFretboardPrefs } from './SoloFretboard';
import { fretWindow, type SongKey, type Spot } from './soloPosition';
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
} from './songTheory';
import { locale, t } from './i18n';

type Props = {
  doc: ScoreDocument;
  clock: PlaybackClock;
  toScore: (time: number) => number;
  /** Jumps to a time in the score. */
  onSeek: (scoreTime: number) => void;
  disabled?: boolean;
  onKeys: (keys: SectionKey[] | undefined) => void;
};

const mod12 = (value: number) => ((value % 12) + 12) % 12;
const list = (items: string[]) => new Intl.ListFormat(locale(), { type: 'conjunction' }).format(items);
const barsText = (run: BarRun) =>
  run.from === run.to
    ? t('Bar {bar}', { bar: run.from })
    : t('Bars {from}–{to}', { from: run.from, to: run.to });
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

/**
 * Preparation: keys by section, the chords as degrees, and the scales of the solos. Everything is
 * worked out from the notes; only the keys can be set by hand.
 */
export function SongAnalysis({ doc, clock, toScore, onSeek, disabled, onKeys }: Props) {
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const names = useLoaded(() => (doc.gp ? guitarProSections(doc.gp) : null), NO_NAMES, doc.gp);
  const setup = useMemo(() => {
    if (doc.solo) return doc.solo;
    const track = guessSoloTrack(doc);
    return track === null ? null : soloSetup(doc, track, SOLO_DEFAULTS);
  }, [doc]);
  const chords = useMemo(
    () => (setup ? backingChords(doc, setup.track) : chordsOfScore(doc, { bassRoots: true })),
    [doc, setup],
  );
  const notes = useMemo(() => pitchedNotes(doc), [doc]);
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
        const auto = (section.solo && doc.solo?.key) || (ranked[0] ?? null);
        const manual = manualKey(doc.keys, section);
        return { ranked, auto, manual, key: manual ?? auto };
      }),
    [sections, notes, chords, bars, doc],
  );
  const [chosen, setChosen] = useState(0);
  const index = Math.min(chosen, sections.length - 1);
  const section = sections[index];

  if (!bars.length || !section)
    return <p className="analysis-hint">{t('This score has no bar data, so it cannot be analysed.')}</p>;
  if (!chords.length)
    return <p className="analysis-hint">{t('No chords were found in these notes, so there is no key.')}</p>;

  const { key, auto, manual, ranked } = keys[index];
  const home = keys[0].key;
  const solos = sections.flatMap((item, i) => (item.solo ? [i] : []));
  // The solo chosen above, else the next one in the song.
  const solo = solos.find((i) => i >= index) ?? solos[0];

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
    <div className="song-analysis">
      <section>
        <h3>{t('Key')}</h3>
        <div className="theory-sections">
          {sections.map((item, i) => (
            <button
              key={`${item.from}-${item.to}-${item.name}`}
              type="button"
              aria-pressed={i === index}
              title={barsText(item)}
              onClick={() => setChosen(i)}
            >
              <span>{item.name}</span>
              <b>{keys[i].key ? keyName(keys[i].key!) : '–'}</b>
            </button>
          ))}
        </div>
        <div className="theory-key">
          <label>
            {t('Key in {section}', { section: section.name })}
            <select
              value={manual ? `${manual.root}${manual.minor ? 'm' : ''}` : ''}
              disabled={disabled}
              onChange={(event) => {
                const { value } = event.target;
                onKeys(
                  withKey(
                    doc.keys,
                    section,
                    value ? { root: parseInt(value, 10), minor: value.endsWith('m') } : null,
                  ),
                );
              }}
            >
              <option value="">
                {auto ? t('Automatic ({key})', { key: keyName(auto) }) : t('Automatic')}
              </option>
              {[false, true].flatMap((minor) =>
                Array.from({ length: 12 }, (_, root) => (
                  <option key={`${root}${minor}`} value={`${root}${minor ? 'm' : ''}`}>
                    {keyName({ root, minor })}
                  </option>
                )),
              )}
            </select>
          </label>
          <span>{remark()}</span>
        </div>
      </section>
      {key && (
        <Progression
          key={`${section.from}-${section.to}`}
          doc={doc}
          bars={bars}
          chords={chords}
          section={section}
          songKey={key}
          clock={clock}
          toScore={toScore}
          onSeek={onSeek}
        />
      )}
      <section>
        <h3>{t('Scales in the solo')}</h3>
        {solo !== undefined && setup && keys[solo].key ? (
          <SoloScales
            key={`${sections[solo].from}-${sections[solo].to}`}
            doc={doc}
            track={setup.track}
            section={sections[solo]}
            chords={chords}
            songKey={keys[solo].key}
            onSeek={onSeek}
          />
        ) : (
          <p className="analysis-hint">
            {t('No solo is marked yet. Choose the solo track under Score › Solo sections.')}
          </p>
        )}
      </section>
    </div>
  );
}

/** Bars shown at once; a whole song would push the solo far down. */
const FIRST_BARS = 16;

function Progression({
  doc,
  bars,
  chords,
  section,
  songKey,
  clock,
  toScore,
  onSeek,
}: {
  doc: ScoreDocument;
  bars: { time: number; bar: number }[];
  chords: ChordEvent[];
  section: BarRun & { name: string };
  songKey: SongKey;
  clock: PlaybackClock;
  toScore: (time: number) => number;
  onSeek: (scoreTime: number) => void;
}) {
  const [all, setAll] = useState(false);
  const cells = useMemo(
    () =>
      Array.from({ length: section.to - section.from + 1 }, (_, i) => {
        const bar = section.from + i;
        const { start, end } = runTimes(bars, { from: bar, to: bar }, doc.duration);
        return { bar, start, chords: chordsWithin(chords, start, end) };
      }),
    [section.from, section.to, bars, chords, doc.duration],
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
  const now = barIndexAt(bars, toScore(usePlaybackTime(clock))) + 1;
  const shown = all ? cells : cells.slice(0, FIRST_BARS);
  return (
    <section>
      <h3>{t('Chords: {section}', { section: section.name })}</h3>
      <div className="theory-chords">
        {shown.map((cell) => (
          <button
            key={cell.bar}
            type="button"
            className={`${cell.chords.some((chord) => facts.foreign.has(chordName(chord))) ? 'foreign' : ''}${cell.bar === now ? ' now' : ''}`}
            title={t('Jump to bar {bar}', { bar: cell.bar })}
            onClick={() => onSeek(cell.start)}
          >
            <small>{cell.bar}</small>
            {cell.chords.length ? (
              cell.chords.map((chord) => (
                <span key={chord.time}>
                  <b>{chordName(chord)}</b>
                  <i>{degreeName(chord, songKey)}</i>
                </span>
              ))
            ) : (
              <span>
                <b>–</b>
              </span>
            )}
          </button>
        ))}
      </div>
      {cells.length > FIRST_BARS && (
        <button className="button subtle small theory-more" onClick={() => setAll(!all)}>
          {all ? t('Show fewer bars') : t('Show all {n} bars', { n: cells.length })}
        </button>
      )}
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
    </section>
  );
}

const place = (spot: Spot) => `${spot.string}-${spot.fret}`;

function SoloScales({
  doc,
  track,
  section,
  chords,
  songKey,
  onSeek,
}: {
  doc: ScoreDocument;
  track: number;
  section: BarRun & { name: string };
  chords: ChordEvent[];
  songKey: SongKey;
  onSeek: (scoreTime: number) => void;
}) {
  const [prefs] = useFretboardPrefs();
  const bars = useMemo(() => scoreBars(doc), [doc]);
  const stored = useMemo(() => doc.notes.filter((note) => note.track === track), [doc.notes, track]);
  // With bends and places on the neck where the file has them, or a worked out fingering.
  const notes: Note[] = useLoaded(() => trackNotes(doc, track), stored, stored);
  const { start, end } = runTimes(bars, section, doc.duration);
  const own = useMemo(() => notesWithin(notes, start, end), [notes, start, end]);
  const passages = useMemo(
    () => soloScales(own, chords, bars, section, songKey, doc.duration),
    [own, chords, bars, section, songKey, doc.duration],
  );
  const targets = useMemo(
    () => targetNotes(own, chords, bars, section, doc.duration),
    [own, chords, bars, section, doc.duration],
  );
  const [chosen, setChosen] = useState(0);
  const passage = passages[Math.min(chosen, passages.length - 1)];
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
    if (passage.missing.length)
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
  const inPassage = notesWithin(
    own,
    runTimes(bars, passage, doc.duration).start,
    runTimes(bars, passage, doc.duration).end,
  );

  return (
    <>
      <div className="theory-passages" role="group" aria-label={section.name}>
        {passages.map((item, i) => (
          <button
            key={item.from}
            type="button"
            aria-pressed={item === passage}
            style={{ flexGrow: item.to - item.from + 1 }}
            onClick={() => {
              setChosen(i);
              onSeek(runTimes(bars, item, doc.duration).start);
            }}
          >
            <span>{barsText(item)}</span>
            <b>{full(item)}</b>
          </button>
        ))}
      </div>
      <p className="theory-scale">{full(passage)}</p>
      <p className="theory-why">{evidence()}</p>
      <ScaleNeck
        notes={inPassage}
        all={own}
        passage={passage}
        songKey={songKey}
        name={name}
        leftHanded={prefs.leftHanded}
        title={t('Fretboard with the tones of {scale}', { scale: full(passage) })}
      />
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
  );
}

function ScaleNeck({
  notes,
  all,
  passage,
  songKey,
  name,
  leftHanded,
  title,
}: {
  notes: Note[];
  all: Note[];
  passage: Passage;
  songKey: SongKey;
  name: (step: number) => string;
  leftHanded: boolean;
  title: string;
}) {
  const placed = notes.flatMap((note) => (note.position ? [note.position] : []));
  const first = all.find((note) => note.position)?.position;
  if (!first || !placed.length) return null;
  const strings = first.tuning.map((open) => open + first.capo);
  const played = new Set(placed.map(place));
  const { from, to } = fretWindow(placed);
  const spots = strings.flatMap((open, string) =>
    Array.from({ length: to - from + 1 }, (_, i) => {
      const spot = { string, fret: from + i };
      return { spot, step: mod12(open + spot.fret - songKey.root), hit: played.has(place(spot)) };
    }),
  );
  return (
    <div className="theory-neck">
      <Neck
        strings={strings.map((open) => name(mod12(open - songKey.root)))}
        from={from}
        to={to}
        leftHanded={leftHanded}
        zone={null}
        strip={[]}
        title={title}
      >
        {(draw) =>
          spots
            .filter((item) => item.hit || passage.scale.steps.includes(item.step))
            .map(({ spot, step, hit }) =>
              draw(
                spot,
                name(step),
                `${hit ? 'played' : 'ghost'} ${step === 0 ? 'root' : passage.scale.telling.includes(step) ? 'tone' : 'other'}`,
              ),
            )
        }
      </Neck>
      <p className="theory-key-colours">
        <span className="root">{t('Root')}</span>
        {passage.scale.telling.length > 0 && <span className="telling">{t('Telling tone')}</span>}
        <span className="played">{t('Other tone played')}</span>
        <span className="ghost">{t('In the scale, not played here')}</span>
      </p>
    </div>
  );
}
