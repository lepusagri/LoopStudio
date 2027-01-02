import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ChevronLeft, Ear, Minus, Plus, SlidersHorizontal, X } from 'lucide-react';
import { createEarSound } from './earAudio';
import type { Band, SongKind } from './earBand';
import {
  Accompaniment,
  HearMyself,
  Listening,
  NoEngine,
  useShift,
  VoiceChoice,
  type EngineProblem,
  type ListenSwitch,
} from './EarSoundSettings';
import { bendSize, fromStandard, shifted, EarGameState, MEASURE_CLICKS, type EarSolo } from './earGameState';
import {
  earSource,
  loadEarPrefs,
  loadLearned,
  MOST_DELAY,
  needsNeck,
  saveEarPrefs,
  saveLearned,
  songShift,
  WORLD_NAMES,
  type EarPrefs,
  type EarVoice,
} from './earPrefs';
import type { EarScene } from './earScene';
import { loadInstrumentSettings } from './InstrumentView';
import { stringColors } from './laneData';
import { useKeepAwake } from './keepAwake';
import { noteName, type Note } from './music';
import { trackNotes } from './NoteLane';
import type { NativeEngine } from './nativeEngine';
import { EarSignal } from './EarSignal';
import { GraphicsChoice, GraphicsNote } from './GraphicsChoice';
import { useHighGraphics, type HighGraphics } from './rockerGraphics';
import type { ScoreDocument } from './ScoreStudio';
import { scoreBars } from './ScoreSongSync';
import { backingChords, estimatedKey } from './scoreKey';
import { loadFretboardPrefs, usePlacedNotes, type Placed } from './SoloFretboard';
import { Difficulty, NeckSwitch } from './Difficulty';
import { PieceRange } from './PieceRange';
import {
  WINDOWS,
  deadName,
  voicesOf,
  earNotes,
  scoreGrid,
  splitSolo,
  SLOWEST,
  tempoLadder,
  type Voice,
} from './soloEar';
import type { Spot } from './soloPosition';
import { sectionName, sectionTimes, type SoloSection } from './soloSections';
import { useGuitarNotes } from './useGuitarNotes';
import { t } from './i18n';

const AMBER = '#f5a524';
const keyOf = (spot: Spot) => `${spot.string}-${spot.fret}`;
const spotAt = (key: string): Spot => {
  const [string, fret] = key.split('-').map(Number);
  return { string, fret };
};

/** Opens the game from the practice view; hidden where there is no solo to learn. */
export function EarGameChip({
  doc,
  track,
  onOpen,
}: {
  doc: ScoreDocument;
  track: number;
  onOpen: () => void;
}) {
  const source = useMemo(() => earSource(doc, track), [doc, track]);
  if (!source) return null;
  return (
    <button
      type="button"
      className="solo-chip"
      title={t('Learn the solo by ear, piece by piece')}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      <Ear size={16} aria-hidden="true" />
      <span>{t('By ear')}</span>
    </button>
  );
}

/**
 * The notes with bends, slides and other techniques, which only the Guitar Pro file knows. Empty
 * until it has been read, so that the game does not start twice.
 */
export function useTechniques<T extends Note>(doc: ScoreDocument, track: number, notes: T[]): T[] {
  const written = !!doc.gp && !doc.edited && track >= 0;
  const [read, setRead] = useState<{ doc: ScoreDocument; track: number; notes: Note[] } | null>(null);
  useEffect(() => {
    if (!written) return;
    let live = true;
    trackNotes(doc, track).then(
      (found) => live && setRead({ doc, track, notes: found }),
      // Without them the notes still sound, only straight.
      () => live && setRead({ doc, track, notes: [] }),
    );
    return () => {
      live = false;
    };
  }, [doc, track, written]);
  return useMemo(() => {
    if (!written) return notes;
    if (read?.doc !== doc || read.track !== track) return [];
    const key = (note: Note) => `${note.midi}|${Math.round(note.time * 1000)}`;
    const known = new Map(read.notes.map((note) => [key(note), note]));
    return notes.map((note) => {
      const { technique, harmonic } = known.get(key(note)) ?? {};
      return technique || harmonic ? { ...note, technique, harmonic } : note;
    });
  }, [doc, track, written, read, notes]);
}

/** What stands on a note: its name once found, and whether it is bent or slides. */
function labelOf(note: Voice, known: boolean, width: number, dead?: boolean): string {
  if (dead) return width < 34 ? 'x' : deadName([note]);
  const name = known ? noteName(note.midi) : '?';
  if (width < 24) return name;
  if (note.bend) return known && width >= 44 ? `${name}↑${noteName(note.midi + note.bend)}` : `${name}↑`;
  return note.glide && note.glide.some((point) => Math.abs(point[1]) >= 0.75) ? `${name}/` : name;
}

/** A solo section as the game needs it. */
export function earSolo(doc: ScoreDocument, track: number, placed: Placed[], section: SoloSection): EarSolo {
  const strings = placed[0].position.tuning.map((open) => open + placed[0].position.capo);
  const grid = scoreGrid(scoreBars(doc), doc.meter, doc.bpm);
  const { start, end } = sectionTimes(doc, section);
  const notes = earNotes(placed, grid, start, end).map((note) => {
    // What is asked is the note at the shown place, also where a file writes it transposed.
    const midi = strings[note.string] + note.fret;
    return {
      ...note,
      midi,
      along: note.along.map((other) => ({ ...other, midi: strings[other.string] + other.fret })),
    };
  });
  const chords = backingChords(doc, track);
  return {
    notes,
    grid,
    chords,
    strings,
    key: doc.solo?.key ?? estimatedKey(doc, chords),
    ...(section.cuts?.length ? { cuts: section.cuts } : {}),
  };
}

/** The solos of a score, and the chosen one as a game needs it; null until its notes are there. */
export function useEarSolo(
  doc: ScoreDocument,
  track: number,
  chosen: string | null,
  tuning: EarPrefs['tuning'],
) {
  const source = useMemo(() => earSource(doc, track), [doc, track]);
  const { notes: fretted, status } = usePlacedNotes(doc, source?.track ?? -1);
  const placed = useTechniques(doc, source?.track ?? -1, fretted);
  const section = source?.sections.find((item) => item.id === chosen) ?? source?.sections[0];
  const retuned = placed.length ? fromStandard(placed[0].position.tuning) : 0;
  const solo = useMemo(
    () =>
      source && section && placed.length
        ? shifted(earSolo(doc, source.track, placed, section), tuning === 'standard' ? retuned : 0)
        : null,
    [doc, source, placed, section, tuning, retuned],
  );
  const hint =
    status ||
    (!source || !fretted.length || (solo && !solo.notes.length)
      ? t('There are no notes with a place on the fretboard here.')
      : '');
  return { source, section, solo, retuned, hint };
}

/** Which solo of the score, when there are several. */
export function SoloPicker({
  doc,
  sections,
  value,
  onChange,
}: {
  doc: ScoreDocument;
  sections: SoloSection[] | undefined;
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  if (!sections || sections.length < 2) return null;
  return (
    <select
      className="ear-solos"
      aria-label={t('Solo')}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {sections.map((item) => (
        <option key={item.id} value={item.id}>
          {doc.solo?.sections.includes(item)
            ? sectionName(doc.solo, item)
            : t('Bars {from}–{to}', { from: item.from, to: item.to })}
        </option>
      ))}
    </select>
  );
}

export type EarGameProps = {
  doc: ScoreDocument;
  track: number;
  /** The native engine, which hears the guitar; without it notes are tapped. */
  engine: NativeEngine | null;
  /** Why it is missing. */
  problem: EngineProblem | null;
  /** The guitar can be heard on this device at all. */
  guitar: boolean;
  guitarInput: number | null;
  /** The recording, to play along. */
  band: Band;
  song: SongKind;
  /** The pitch set for the recording (semitones). */
  pitch: number;
  voice: EarVoice;
  onVoice: (voice: EarVoice) => void;
  /** One's own guitar shall be heard through the effect chain. */
  onHearMyself: (on: boolean) => void;
  onClose: () => void;
  midi: ListenSwitch;
  /** The solo to play; null is the first one. */
  chosen: string | null;
  onChoose: (id: string) => void;
  /** The choice between the games, for the head. */
  games: ReactNode;
};

/** Over the whole window: learning a solo by ear, piece by piece. */
export function EarGame({
  doc,
  track,
  engine,
  problem,
  guitar,
  guitarInput,
  band,
  song,
  pitch,
  voice,
  onVoice,
  onHearMyself,
  onClose,
  midi,
  chosen,
  onChoose,
  games,
}: EarGameProps) {
  const [prefs, setPrefs] = useState<EarPrefs>(() => {
    const saved = loadEarPrefs();
    return guitar ? saved : { ...saved, answer: 'tap' };
  });
  const [made, setGame] = useState<EarGameState | null>(null);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [settings, setSettings] = useState(false);
  const graphics = useHighGraphics('flight');
  const { source, section, solo, retuned, hint } = useEarSolo(doc, track, chosen, prefs.tuning);
  const away = songShift(retuned, prefs.tuning, pitch);
  const shift = useShift(voice === 'song' ? away : 0);
  // Another solo: the game before it is over.
  const game = made?.solo === solo ? made : null;
  const current = useRef({ prefs, game, onClose, settings });
  useEffect(() => {
    current.current = { prefs, game, onClose, settings };
  });
  useKeepAwake(true);

  const docId = doc.id,
    sectionId = section?.id;
  useEffect(() => {
    if (!solo?.notes.length) return;
    const soloId = `${docId}|${sectionId}`;
    // Which notes the pieces start with: split another way, the steps are others.
    const pieces = () =>
      [
        ...(next?.cuts ?? splitSolo(solo.notes, current.current.prefs.length, solo.grid)),
        solo.notes.length,
      ].join('.');
    let next: EarGameState | null = null;
    const first = solo.cuts ? null : pieces();
    next = new EarGameState(
      solo,
      current.current.prefs,
      createEarSound(() => shift.current),
      redraw,
      first ? loadLearned(soloId, first) : [],
      (learned) => saveLearned(soloId, pieces(), learned),
      band,
    );
    if (!first) next.resumeFrom(loadLearned(soloId, pieces()));
    setGame(next);
    return () => next?.dispose();
  }, [solo, docId, sectionId, band, shift]);

  const change = useCallback((part: Partial<EarPrefs>) => {
    const next = { ...current.current.prefs, ...part };
    saveEarPrefs(next);
    setPrefs(next);
    current.current.prefs = next;
    current.current.game?.setOptions(next);
  }, []);

  // The keys belong to the game; the player behind it must not hear them.
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.stopPropagation();
      const { game, onClose, settings } = current.current;
      const target = event.target instanceof Element ? event.target : null;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (settings) setSettings(false);
        else onClose();
      } else if (event.key === ' ' && (game?.pass || game?.measuring)) {
        // Playing along with the space bar.
        event.preventDefault();
        if (!event.repeat && current.current.prefs.answer === 'tap') game.strike();
      } else if (event.key === ' ' || event.key === 'Enter') {
        const spot = target?.closest<SVGGElement>('g[data-spot]')?.dataset.spot;
        if (spot) {
          event.preventDefault();
          game?.pick(spotAt(spot));
        } else if (event.key === ' ' && !target?.closest('button, select, input')) {
          event.preventDefault();
          if (!event.repeat && game) goOn(game);
        }
      }
    };
    // A space let go would press the button that has the focus.
    const release = (event: KeyboardEvent) => {
      const { game } = current.current;
      if (event.key === ' ' && (game?.pass || game?.measuring)) event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', press, true);
    window.addEventListener('keyup', release, true);
    return () => {
      window.removeEventListener('keydown', press, true);
      window.removeEventListener('keyup', release, true);
    };
  }, []);

  useEffect(() => {
    game?.pause(settings);
  }, [game, settings]);
  const { press } = midi;
  useEffect(() => {
    press.current = () => {
      const { game, settings } = current.current;
      if (!game || settings || game.measuring) return;
      if (game.phase === 'learned') game.goOn();
      else game.listen(true);
    };
    return () => {
      press.current = null;
    };
  }, [press]);

  // The guitar: the engine listens to its input before the effect chain, as for the tuner.
  const listening = prefs.answer === 'guitar' && !!engine;
  const hears = listening && prefs.monitor;
  useEffect(() => {
    onHearMyself(hears);
    return () => onHearMyself(false);
  }, [hears, onHearMyself]);
  const guitarError = useGuitarNotes(listening, guitarInput, {
    wanted: () => current.current.game?.chordsNow(performance.now()) ?? [],
    dead: () => !!current.current.game?.deadNow(performance.now()),
    watch: (midi, levels) => current.current.game?.watch(midi, levels),
    hear: (note) => current.current.game?.hear(note),
  });

  const next = game ? game.next() : -1;
  const neckNeeded = needsNeck(prefs, game?.phase === 'find');
  return (
    <div
      className={`ear-view${game?.pass ? ' ear-run' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={t('Solo by ear')}
    >
      <div className="ear-side">
        <header className="ear-head">
          <button type="button" className="ear-icon" aria-label={t('Back')} onClick={onClose}>
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
          <div className="ear-title">
            <h2>{t('Solo by ear')}</h2>
            <small>
              {game &&
                game.title(game.step) +
                  (game.single ? ` ${t('of {n}', { n: game.pieces })}` : '') +
                  (next < 0 || next === game.index
                    ? ''
                    : ` · ${t('then: {step}', { step: game.title(game.steps[next]) })}`)}
            </small>
          </div>
          {games}
          <SoloPicker doc={doc} sections={source?.sections} value={section?.id} onChange={onChoose} />
          <button
            type="button"
            className={`ear-icon${settings ? ' on' : ''}`}
            aria-expanded={settings}
            aria-label={t('Settings')}
            title={t('Settings')}
            onClick={() => {
              game?.stop();
              setSettings(!settings);
            }}
          >
            <SlidersHorizontal size={20} aria-hidden="true" />
          </button>
        </header>
        {game && (
          <>
            <Way game={game} />
            <div className="ear-phase">
              <PieceRange
                pieces={game.pieces}
                from={game.step.from}
                to={game.step.to}
                onChoose={(from, to) => game.choose(from, to)}
              />
              <Choice
                label={t('Step')}
                value={game.phase === 'find' ? 'find' : 'time'}
                options={[...(game.single ? ([['find', t('Find')]] as const) : []), ['time', t('In time')]]}
                onChange={(value) => (value === 'find' ? game.find() : game.inTime())}
              />
              <Difficulty value={prefs.help} onChange={(help) => change({ help })} />
              {prefs.view === 'signal' && (
                <NeckSwitch on={prefs.neck} needed={neckNeeded} onChange={(neck) => change({ neck })} />
              )}
              {game.phase !== 'find' && <Tempos game={game} />}
            </div>
            <Strip game={game} />
          </>
        )}
        <p className={`ear-say ${game?.message.tone ?? ''}`} role="status">
          {hint || (listening || prefs.answer === 'tap' ? game?.message.text : problem?.text)}
        </p>
        {!listening && prefs.answer === 'guitar' && <NoEngine problem={problem} />}
        {guitarError && <p className="ear-error">{guitarError}</p>}
      </div>
      <div
        className="ear-neck"
        onPointerDown={(event) => {
          if (!game?.pass || prefs.answer !== 'tap') return;
          if (event.target instanceof Element && event.target.closest('.ear-choice')) return;
          event.preventDefault();
          game.strike();
        }}
      >
        {game && (
          <>
            <div className="ear-neck-head">
              <Place game={game} signal={prefs.view === 'signal' && !prefs.neck && !neckNeeded} />
              <Choice
                label={t('View')}
                value={prefs.view}
                options={[
                  ['neck', t('Fretboard')],
                  ['3d', '3D'],
                  ['signal', t('Signal')],
                ]}
                onChange={(view) => change({ view })}
              />
            </div>
            {prefs.view === '3d' ? (
              <Lane key={docId + sectionId} game={game} />
            ) : prefs.view === 'signal' ? (
              <>
                <EarSignal
                  game={game}
                  guitar={prefs.answer === 'guitar'}
                  deep={prefs.deep}
                  world={prefs.world === 'auto' ? WORLD_NAMES[game.index % WORLD_NAMES.length] : prefs.world}
                  graphics={graphics}
                  onDeep={(deep) => change({ deep })}
                />
                {(prefs.neck || neckNeeded) && <Neck game={game} small />}
              </>
            ) : (
              <Neck game={game} />
            )}
          </>
        )}
      </div>
      {game && <Buttons game={game} />}
      <GraphicsNote {...graphics} />
      {settings && game && (
        <Settings
          game={game}
          prefs={prefs}
          guitar={guitar}
          byHand={!!solo?.cuts}
          retuned={retuned !== 0}
          voice={<VoiceChoice away={away} voice={voice} onVoice={onVoice} />}
          song={song}
          midi={midi}
          graphics={graphics}
          change={change}
          onClose={() => setSettings(false)}
        />
      )}
    </div>
  );
}

/** What the large button does. */
function goOn(game: EarGameState) {
  if (game.playing) game.stop();
  else if (game.phase === 'learned') game.goOn();
  else if (game.phase === 'time') game.play();
  else game.listen();
}

function Buttons({ game }: { game: EarGameState }) {
  const { phase, playing } = game;
  const go = playing
    ? t('Stop')
    : phase === 'learned'
      ? game.next() < 0
        ? t('From the start')
        : t('Go on')
      : phase === 'time'
        ? t('Play along')
        : t('Listen');
  return (
    <div className="ear-play">
      {phase === 'find' ? (
        <button type="button" aria-pressed={game.slow} onClick={() => game.setSlow(!game.slow)}>
          {t('Slowly')}
        </button>
      ) : (
        <button type="button" disabled={playing} onClick={() => game.listen()}>
          {t('Listen')}
        </button>
      )}
      <button
        type="button"
        className="ear-go"
        onClick={(event) => {
          // The space bar plays along; it must not press this button again.
          event.currentTarget.blur();
          goOn(game);
        }}
      >
        {go}
      </button>
      {phase === 'find' ? (
        <button type="button" disabled={game.shown} onClick={() => game.showHint()}>
          {game.shownString === null ? t('Show string') : t('Show note')}
        </button>
      ) : phase === 'learned' ? (
        <button type="button" disabled={playing} onClick={() => game.play()}>
          {t('Once more')}
        </button>
      ) : (
        <button type="button" disabled={playing} onClick={() => game.skip()}>
          {t('Skip')}
        </button>
      )}
    </div>
  );
}

export function Choice<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className="ear-choice" role="group" aria-label={label}>
      {options.map(([id, text]) => (
        <button
          key={id}
          type="button"
          aria-pressed={value === id}
          disabled={disabled}
          onClick={() => value !== id && onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** The pieces in a row; learned neighbours have become one. */
function Way({ game }: { game: EarGameState }) {
  const row = useRef<HTMLDivElement>(null);
  const { steps, learned, step } = game;
  const blocks: { index: number; done: boolean }[] = [];
  for (let piece = 0; piece < game.pieces;) {
    let index = -1;
    steps.forEach(({ from, to }, i) => {
      if (!learned.has(i) || from > piece || to <= piece) return;
      if (index < 0 || to - from > steps[index].to - steps[index].from) index = i;
    });
    const done = index >= 0;
    if (!done) index = steps.findIndex(({ from, to }) => from === piece && to === piece + 1);
    blocks.push({ index, done });
    piece = steps[index].to;
  }
  useEffect(() => {
    const here = row.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (row.current && here)
      row.current.scrollTo?.({ left: here.offsetLeft - row.current.clientWidth / 3, behavior: 'smooth' });
  }, [game.index]);
  return (
    <div className="ear-way" ref={row}>
      {blocks.map(({ index, done }) => {
        const { from, to } = steps[index];
        return (
          <button
            key={from}
            type="button"
            className={done ? 'done' : ''}
            style={{ flexGrow: to - from }}
            aria-current={from < step.to && to > step.from}
            aria-label={
              done ? t('{step}, learned', { step: game.title(steps[index]) }) : game.title(steps[index])
            }
            onClick={() => game.start(index)}
          >
            {to - from > 1 ? `${from + 1}–${to}` : to}
          </button>
        );
      })}
    </div>
  );
}

function Tempos({ game }: { game: EarGameState }) {
  const { tempo, clean } = game.tempo,
    learned = game.phase === 'learned';
  const all = tempoLadder(game.options.rules, game.goal, tempo);
  // Small steps make a long ladder: what lies around the current tempo.
  const at = all.indexOf(tempo),
    from = Math.max(0, Math.min(at - 2, all.length - 5));
  return (
    <div className="ear-tempo">
      {all.slice(from, from + 5).map((value) => (
        <button
          key={value}
          type="button"
          className={value < tempo || learned ? 'done' : ''}
          aria-current={value === tempo}
          aria-label={t('Tempo {n} %', { n: value })}
          onClick={() => game.setTempo(value)}
        >
          {value}
          {value === tempo && ' %'}
        </button>
      ))}
      <span
        className="ear-dots"
        role="img"
        aria-label={t('{n} of {count} clean passes', { n: clean, count: game.options.rules.passes })}
      >
        {Array.from({ length: game.options.rules.passes }, (_, i) => (
          <i key={i} className={i < clean || learned ? 'on' : ''} />
        ))}
      </span>
    </div>
  );
}

function useWidth<T extends Element>() {
  const box = useRef<T>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setWidth(Math.max(200, element.clientWidth || 600)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [box, width] as const;
}

/** The notes of the piece in their rhythm, as steps up and down; only found ones tell their names. */
function Strip({ game }: { game: EarGameState }) {
  const [box, W] = useWidth<HTMLDivElement>();
  const line = useRef<SVGLineElement>(null);
  const small = W < 500;
  const H = small ? 88 : 104;
  const { notes, pass, found, phase, sounding, count, step, solo } = game;
  // As many whole pieces as are easy to read, so that the picture jumps rarely.
  const offset = game.edge(step.from);
  let first = step.from,
    after = first + 1;
  for (;;) {
    const from = solo.notes[game.edge(first)].at;
    while (after < step.to) {
      const last = solo.notes[game.edge(after + 1) - 1];
      if (last.at + last.length - from > (small ? 10 : 17)) break;
      after++;
    }
    if (game.piece < after) break;
    first = after;
    after = first + 1;
  }
  const begin = game.edge(first) - offset,
    shown = notes.slice(begin, game.edge(after) - offset);
  const last = shown[shown.length - 1],
    start = shown[0].at,
    total = last.at + last.length - start;
  // Steps of the notes in sight, so that even a half step shows.
  const pitches = shown.flatMap(voicesOf).map((voice) => voice.midi),
    low = Math.min(...pitches),
    high = Math.max(...pitches),
    range = Math.max(5, high - low);
  const xOf = (units: number) => ((units - start) / total) * W;
  const now = performance.now();

  const running = !!pass;
  useEffect(() => {
    if (!running) return;
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const time = game.timeAt(performance.now());
      if (time === null || !line.current) return;
      const x = ((game.solo.grid.toUnits(time) - start) / total) * W;
      line.current.setAttribute('x1', String(x));
      line.current.setAttribute('x2', String(x));
      line.current.style.opacity = x < 0 || x > W ? '0' : '1';
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [running, game, start, total, W]);

  return (
    <div
      className="ear-strip"
      onPointerDown={(event) => {
        if (!pass || game.options.answer !== 'tap') return;
        event.preventDefault();
        game.strike();
      }}
    >
      <div ref={box}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          height={H}
          role="img"
          aria-label={t('The notes of the piece as steps up and down')}
        >
          {shown.map((note, k) => {
            const i = begin + k,
              slim = note.length < 1,
              x = xOf(note.at) + (slim ? 1 : 3),
              width = Math.max(3, (note.length / total) * W - (slim ? 2 : 6));
            const known = i < found,
              hit = pass?.hits.get(i),
              gone = game.isGone(i, now),
              open = !!pass && hit === undefined && !gone;
            const state = gone
              ? 'gone'
              : open
                ? 'open'
                : known
                  ? 'known'
                  : i === sounding
                    ? 'sounds'
                    : i === found && phase === 'find'
                      ? 'next'
                      : '';
            const yOf = (midi: number) => H / 2 - 14 - ((midi - (low + high) / 2) / range) * (H - 34);
            const y = yOf(note.midi);
            if (note.along.length) {
              // Two strings: slimmer, and never over each other.
              const TALL = 21,
                voices = voicesOf(note).sort((a, b) => b.midi - a.midi),
                places: number[] = [];
              for (const { midi } of voices)
                places.push(Math.max(yOf(midi) + 3, (places[places.length - 1] ?? -TALL) + TALL + 2));
              const over = Math.max(0, places[places.length - 1] + TALL + 2 - H);
              return (
                <g key={i} className={`ear-note ${state}${i === sounding && !pass ? ' now' : ''}`}>
                  {voices.map((voice, n) => {
                    const top = Math.max(1, places[n] - over);
                    return (
                      <Fragment key={voice.string}>
                        <rect x={x} y={top} width={width} height={TALL} rx={Math.min(6, width / 3)} />
                        {width >= 13 && (
                          <text x={x + width / 2} y={top + 15.5} fontSize={width < 24 ? 12 : 14}>
                            {labelOf(voice, known || game.namedAt(i), width, note.dead)}
                          </text>
                        )}
                      </Fragment>
                    );
                  })}
                  {hit !== undefined && (
                    <path
                      className="ear-hit"
                      d={`M${Math.max(2, xOf(solo.grid.toUnits(hit)))} ${y - 6}v40`}
                    />
                  )}
                </g>
              );
            }
            return (
              <g key={i} className={`ear-note ${state}${i === sounding && !pass ? ' now' : ''}`}>
                <rect x={x} y={y} width={width} height={28} rx={Math.min(8, width / 3)} />
                {width >= 13 && (
                  <text x={x + width / 2} y={y + 19} fontSize={width < 24 ? 13 : 15}>
                    {labelOf(note, known || game.namedAt(i), width, note.dead)}
                  </text>
                )}
                {hit !== undefined && (
                  <path className="ear-hit" d={`M${Math.max(2, xOf(solo.grid.toUnits(hit)))} ${y - 6}v40`} />
                )}
              </g>
            );
          })}
          {pass && <line ref={line} className="ear-now" y1={0} y2={H} style={{ opacity: 0 }} />}
          {count > 0 && (
            <>
              <rect width={W} height={H} className="ear-dim" />
              <text className="ear-count" x={W / 2} y={H / 2 + 20}>
                {count}
              </text>
            </>
          )}
        </svg>
      </div>
    </div>
  );
}

/** Where the hand is, and what the guitar was heard to play. */
function Place({ game, signal }: { game: EarGameState; signal: boolean }) {
  // Where there is no neck to see, the place is told in words.
  const next = game.notes[game.nextShown()];
  const place = game.placeOf(game.piece);
  const wanted = game.phase === 'find' ? game.notes[game.found] : undefined,
    bend = wanted?.bend ?? 0;
  return (
    <span className="ear-place">
      {place.box !== null && (
        <>
          {t('Pentatonic')} <b>{t('Box {n}', { n: place.box })}</b>
          <i className="ear-break" />
        </>
      )}
      {t('Frets {from} to {to}', { from: place.from, to: place.to })}
      {bend > 0 && (
        <>
          <i className="ear-break" />
          <b className="ear-bend">↑ {t('Bend: {how}', { how: bendSize(bend) })}</b>
        </>
      )}
      {!!wanted?.dead && (
        <>
          <i className="ear-break" />
          <b className="ear-bend">{t('Dead note: damp the string')}</b>
        </>
      )}
      {!!wanted?.along.length && !wanted.dead && !next && (
        <>
          <i className="ear-break" />
          <b className="ear-bend">{t('Double stop: two strings')}</b>
        </>
      )}
      {next && (signal || next.dead) && (
        <>
          <i className="ear-break" />
          <b className="ear-bend">
            {t('Next:')}{' '}
            {voicesOf(next)
              .map(({ string, fret }) => `${noteName(game.solo.strings[string])} ${fret}`)
              .join(' + ')}
          </b>
        </>
      )}
      {game.options.answer === 'guitar' && (
        <>
          {' · '}
          {t('Heard:')} <b>{game.heardName || '–'}</b>
        </>
      )}
    </span>
  );
}

const spotLabel = (game: EarGameState, spot: Spot) =>
  t('{string} string, fret {fret}', { string: noteName(game.solo.strings[spot.string]), fret: spot.fret });

/** The part of the neck with the notes it could be. */
function Neck({ game, small = false }: { game: EarGameState; small?: boolean }) {
  const [box, W] = useWidth<HTMLDivElement>();
  // As the fretboard under the notes: the high string on top.
  const leftHanded = useMemo(
    () => loadInstrumentSettings().leftHanded || loadFretboardPrefs().leftHanded,
    [],
  );
  const { piece, found, phase, missed, shownString, sounding, pass, notes, solo } = game;
  const place = game.placeOf(piece),
    own = game.notesOf(piece),
    offset = game.edge(piece) - game.edge(game.step.from);
  const count = solo.strings.length,
    from = Math.max(0, place.from - 1),
    to = place.to + 1,
    LEFT = 24,
    fretWidth = (W - LEFT - 2) / (to - from + 1),
    // Under the flight it leaves the room to the picture.
    gap = !small ? 44 : window.innerHeight <= 520 ? 22 : window.innerHeight <= 940 ? 24 : 32,
    top = gap / 2 + 2,
    high = gap * count,
    H = top + gap * (count - 0.5) + 24,
    radius = Math.min(gap * 0.4, fretWidth * 0.4, 18);
  const x = (fret: number) => LEFT + ((leftHanded ? to - fret : fret - from) + 0.5) * fretWidth;
  const y = (string: number) => top + string * gap;
  const frets = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const numbers = new Map<string, number[]>();
  own.slice(0, Math.max(0, found - offset)).forEach((note, i) => {
    for (const voice of voicesOf(note))
      numbers.set(keyOf(voice), [...(numbers.get(keyOf(voice)) ?? []), i + 1]);
  });
  const dead = new Set(
    own
      .filter((note) => note.dead)
      .flatMap(voicesOf)
      .map(keyOf),
  );
  const keysOf = (on: boolean | null, note: number) => new Set(on ? voicesOf(notes[note]).map(keyOf) : []);
  const upcoming = game.nextShown();
  // Shown as long as it is wanted, not just for a moment as a hint.
  const told =
    upcoming >= 0 && (!!pass || game.options.help === 'place' || game.hint === 2 || !!notes[upcoming].dead);
  const wanted = keysOf(upcoming >= 0, upcoming),
    playing = keysOf(sounding >= 0 && sounding < found, sounding),
    struck = keysOf(pass && pass.hits.has(game.reached), game.reached);
  // The strings to look on, once they are shown.
  const strings = shownString === null ? [] : voicesOf(notes[found]).map((voice) => voice.string);
  const middle = (count - 1) / 2;
  return (
    <div className="ear-board" ref={box}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="group"
        aria-label={t('Fretboard with the possible notes')}
        onClick={(event) => {
          const spot = (event.target as Element).closest<SVGGElement>('g[data-spot]');
          if (!spot) return;
          if (event.detail) spot.blur();
          game.pick(spotAt(spot.dataset.spot!));
        }}
      >
        <rect
          x={LEFT}
          y={top - gap / 2}
          width={W - LEFT - 2}
          height={high}
          rx={6}
          className="ear-wood"
          fill="#241d19"
        />
        <rect
          x={Math.min(x(place.from), x(place.to)) - fretWidth / 2}
          y={top - gap / 2}
          width={(place.to - place.from + 1) * fretWidth}
          height={high}
          fill="#ffffff14"
        />
        {frets.map((fret) => (
          <g key={fret}>
            {[3, 5, 7, 9, 15, 17, 19, 21].includes(fret) && (
              <circle cx={x(fret)} cy={top + middle * gap} r={5} fill="#574a42" />
            )}
            {(fret === 12 || fret === 24) &&
              [middle - 1, middle + 1].map((row) => (
                <circle key={row} cx={x(fret)} cy={top + row * gap} r={5} fill="#574a42" />
              ))}
            <path
              d={`M${x(fret) + ((leftHanded ? -1 : 1) * fretWidth) / 2} ${top - gap / 2}v${high}`}
              stroke={fret === 0 ? '#e8e0d0' : '#7d736b'}
              strokeWidth={fret === 0 ? 5 : 2}
            />
            <text className="ear-fret" x={x(fret)} y={H - 4}>
              {fret}
            </text>
          </g>
        ))}
        {solo.strings.map((open, string) => (
          <g key={string}>
            <path d={`M${LEFT} ${y(string)}H${W - 2}`} stroke="#a9a39b" strokeWidth={0.9 + string * 0.35} />
            {strings.includes(string) && (
              <path
                className="ear-lit"
                d={`M${LEFT} ${y(string)}H${W - 2}`}
                stroke={stringColors(count)[string]}
              />
            )}
            <text className="ear-string" x={2} y={y(string) + 5}>
              {noteName(open)}
            </text>
          </g>
        ))}
        {phase !== 'find' && own.length > 1 && (
          <path
            d={`M${own.map((note) => `${x(note.fret)} ${y(note.string)}`).join('L')}`}
            fill="none"
            stroke={AMBER}
            strokeWidth={4}
            strokeLinejoin="round"
            opacity={0.7}
          />
        )}
        {place.choices.map((spot) => {
          const key = keyOf(spot),
            found = numbers.get(key),
            wrong = !!missed && keyOf(missed) === key;
          return (
            <g
              key={key}
              className={`ear-spot${wrong ? ' wrong' : found ? ' found' : ''}${wanted.has(key) ? (told ? ' up' : ' show') : game.isHalf(spot) ? ' show' : told && pass ? ' rest' : ''}${strings.length && !strings.includes(spot.string) ? ' off' : ''}`}
              data-spot={key}
              tabIndex={0}
              role="button"
              aria-label={spotLabel(game, spot) + (found ? `, ${t('found')}` : '')}
            >
              <rect
                x={x(spot.fret) - fretWidth / 2}
                y={y(spot.string) - gap / 2}
                width={fretWidth}
                height={gap}
                fill="transparent"
              />
              {(playing.has(key) || struck.has(key)) && (
                <circle className="ear-ring" cx={x(spot.fret)} cy={y(spot.string)} r={radius + 4} />
              )}
              <circle className="ear-dot" cx={x(spot.fret)} cy={y(spot.string)} r={radius} />
              {found ? (
                <text x={x(spot.fret)} y={y(spot.string) + 5} fontSize={found.length > 2 ? 11 : 14}>
                  {(found.length > 3 ? `${found[0]}…` : found.join('·')) + (dead.has(key) ? 'x' : '')}
                </text>
              ) : dead.has(key) ? (
                <text
                  className="ear-dead"
                  x={x(spot.fret)}
                  y={y(spot.string) + 6}
                  fill={wanted.has(key) ? '#1b1203' : stringColors(count)[spot.string]}
                >
                  x
                </text>
              ) : (
                game.isRoot(spot) &&
                !wrong && <circle className="ear-root" cx={x(spot.fret)} cy={y(spot.string)} r={4} />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The same in 3D: gates come towards the strings, notes are tapped there. */
function Lane({ game }: { game: EarGameState }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pads = useRef<HTMLDivElement>(null);
  const scene = useRef<{ scene: EarScene; wake: () => void } | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');

  useEffect(() => {
    let live = true;
    let end = () => {};
    void (async () => {
      const [{ createEarScene }] = await Promise.all([
        import('./earScene'),
        document.fonts?.load("700 84px 'Space Grotesk'").catch(() => []),
      ]);
      const element = canvas.current;
      if (!live || !element) return;
      const { lowOnTop, leftHanded } = loadInstrumentSettings();
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const made = createEarScene(element, game, { lowOnTop, leftHanded, still });
      let frame = 0,
        rest = 0;
      const layButtons = () => {
        for (const button of pads.current?.querySelectorAll<HTMLElement>('[data-spot]') ?? []) {
          const box = made.boxOf(spotAt(button.dataset.spot!));
          for (const [name, value] of Object.entries(box)) button.style.setProperty(name, `${value}px`);
        }
      };
      const draw = (now: number) => {
        const { moving, turned } = made.render(now);
        if (turned) layButtons();
        rest = moving ? 0 : rest + 1;
        // Nothing moves: no need to draw until the game changes.
        frame = rest < 3 ? requestAnimationFrame(draw) : 0;
      };
      const wake = () => {
        rest = 0;
        layButtons();
        if (!frame) frame = requestAnimationFrame(draw);
      };
      const sized = new ResizeObserver(() => {
        made.resize();
        wake();
      });
      sized.observe(element);
      scene.current = { scene: made, wake };
      end = () => {
        scene.current = null;
        cancelAnimationFrame(frame);
        sized.disconnect();
        made.dispose();
      };
      setState('ready');
    })().catch((reason) => {
      console.error('Solo by ear in 3D:', reason);
      if (live) setState('failed');
    });
    return () => {
      live = false;
      end();
    };
  }, [game]);

  // After every change of the game: it redraws this component.
  useEffect(() => {
    scene.current?.scene.update();
    scene.current?.wake();
  });

  const { choices } = game.placeOf(game.piece);
  return (
    <div className="ear-lane">
      <canvas ref={canvas} aria-hidden="true" />
      <div ref={pads} role="group" aria-label={t('Fretboard with the possible notes')}>
        {state === 'ready' &&
          choices.map((spot) => (
            <button
              key={keyOf(spot)}
              type="button"
              className="ear-pad"
              data-spot={keyOf(spot)}
              aria-label={spotLabel(game, spot)}
              onClick={(event) => {
                if (event.detail) event.currentTarget.blur();
                game.pick(spot);
              }}
            />
          ))}
      </div>
      {state !== 'ready' && (
        <p className="ear-wait" role="status">
          {state === 'loading'
            ? t('Loading 3D …')
            : t('The 3D view could not start on this device. The fretboard still works.')}
        </p>
      )}
    </div>
  );
}

function Stepper({
  label,
  value,
  unit,
  step,
  low,
  high,
  onChange,
}: {
  label: string;
  value: number;
  unit: string;
  step: number;
  low: number;
  high: number;
  onChange: (value: number) => void;
}) {
  const set = (next: number) => onChange(Math.max(low, Math.min(high, next)));
  return (
    <div className="ear-row">
      <span>{label}</span>
      <div className="ear-stepper" role="group" aria-label={label}>
        <button
          type="button"
          aria-label={t('Less')}
          disabled={value <= low}
          onClick={() => set(value - step)}
        >
          <Minus size={16} aria-hidden="true" />
        </button>
        <output>
          {value} {unit}
        </output>
        <button
          type="button"
          aria-label={t('More')}
          disabled={value >= high}
          onClick={() => set(value + step)}
        >
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function Settings({
  game,
  prefs,
  guitar,
  byHand,
  retuned,
  voice,
  song,
  midi,
  graphics,
  change,
  onClose,
}: {
  game: EarGameState;
  prefs: EarPrefs;
  guitar: boolean;
  byHand: boolean;
  /** The notes are written for a guitar tuned down or up. */
  retuned: boolean;
  voice: ReactNode;
  song: SongKind;
  midi: ListenSwitch;
  graphics: HighGraphics;
  change: (part: Partial<EarPrefs>) => void;
  onClose: () => void;
}) {
  const { rules, answer, delay } = prefs;
  const [result, setResult] = useState('');
  const rule = (part: Partial<EarPrefs['rules']>) => {
    const next = { ...rules, ...part };
    // The start never lies above the goal.
    if (part.start !== undefined) next.goal = Math.max(next.goal, part.start);
    if (part.goal !== undefined) next.start = Math.min(next.start, part.goal);
    change({ rules: next });
  };
  const row = (label: string, control: ReactNode) => (
    <div className="ear-row">
      <span>{label}</span>
      {control}
    </div>
  );
  const { measuring } = game;
  return (
    <div className="ear-shade" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <section className="ear-settings" aria-label={t('Settings')}>
        <header>
          <h3>{t('Settings')}</h3>
          <button type="button" className="ear-icon" aria-label={t('Close')} onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        {row(
          t('Answer with'),
          <Choice
            label={t('Answer with')}
            value={answer}
            options={[
              ['tap', t('Tapping')],
              ['guitar', t('Guitar')],
            ]}
            disabled={!guitar}
            onChange={(value) => {
              setResult('');
              change({ answer: value });
            }}
          />,
        )}
        <p>
          {!guitar
            ? t('The guitar can only be heard in the installed app, not in the browser.')
            : answer === 'guitar'
              ? t(
                  'LoopStudio listens to the guitar input. In time both pitch and moment count. With a microphone, wear headphones, else it hears the accompaniment as well.',
                )
              : t('In time only the moment counts: tap anywhere on the neck or press the space bar.')}
        </p>
        {guitar && answer === 'guitar' && <HearMyself prefs={prefs} change={change} />}
        <Listening prefs={prefs} change={change} midi={midi} />
        <Accompaniment prefs={prefs} song={song} change={change} />
        {voice}
        {retuned && (
          <>
            {row(
              t('Tuning of the guitar'),
              <Choice
                label={t('Tuning of the guitar')}
                value={prefs.tuning}
                options={[
                  ['standard', t('E standard')],
                  ['written', t('As in the notes')],
                ]}
                onChange={(tuning) => change({ tuning })}
              />,
            )}
            <p>
              {t(
                'This song is written for a guitar tuned differently. With E standard, the game expects your guitar as it is; the frets stay the same.',
              )}
            </p>
          </>
        )}
        {row(
          t('Length of the pieces'),
          <Choice
            label={t('Length of the pieces')}
            value={prefs.length}
            options={[
              ['short', t('Short')],
              ['medium', t('Medium')],
              ['long', t('Long')],
            ]}
            disabled={byHand}
            onChange={(length) => change({ length })}
          />,
        )}
        {byHand && <p>{t('The pieces of this solo were set by hand when preparing it.')}</p>}
        {row(
          t('Notes to choose from'),
          <Choice
            label={t('Notes to choose from')}
            value={prefs.level}
            options={[
              ['easy', t('Few')],
              ['medium', t('The box')],
              ['hard', t('Every fret')],
            ]}
            onChange={(level) => change({ level })}
          />,
        )}
        {row(
          t('World'),
          <Choice
            label={t('World')}
            value={prefs.world}
            options={[
              ['auto', t('In turn')],
              ['space', t('Outer space')],
              ['city', t('Neon city')],
              ['sky', t('Islands')],
            ]}
            onChange={(world) => change({ world })}
          />,
        )}
        <p className="ear-note-line">
          {t('In the signal view in 3D. In turn: every piece is another level.')}
        </p>
        {row(
          t('Next note over the ship'),
          <Choice
            label={t('Next note over the ship')}
            value={prefs.board ? 'on' : 'off'}
            options={[
              ['on', t('On')],
              ['off', t('Off')],
            ]}
            onChange={(board) => change({ board: board === 'on' })}
          />,
        )}
        <GraphicsChoice {...graphics} />
        {row(
          t('Sound of the guitar'),
          <Choice
            label={t('Sound of the guitar')}
            value={prefs.guitar}
            options={[
              ['crunch', t('Crunch')],
              ['lead', t('Distorted')],
              ['clean', t('Clean')],
            ]}
            onChange={(guitar) => change({ guitar })}
          />,
        )}
        {row(
          t('Show the string'),
          <Choice
            label={t('Show the string')}
            value={prefs.strings ? 'always' : 'hint'}
            options={[
              ['hint', t('As a hint')],
              ['always', t('Always')],
            ]}
            onChange={(value) => change({ strings: value === 'always' })}
          />,
        )}
        {row(
          t('Accuracy'),
          <Choice
            label={t('Accuracy')}
            value={prefs.accuracy}
            options={[
              ['loose', t('Loose')],
              ['normal', t('Normal')],
              ['strict', t('Strict')],
            ]}
            onChange={(accuracy) => change({ accuracy })}
          />,
        )}
        <p>
          {prefs.accuracy === 'loose'
            ? t(
                'In time, notes count up to {ms} ms early or late; slower tempos give more, fast runs less. Noise between them does not matter, and one note in four may be missed.',
                { ms: WINDOWS.loose * 1000 },
              )
            : t(
                'In time, notes count up to {ms} ms early or late; slower tempos give more, fast runs less. One slip per ten notes is allowed; a stroke too many is one as well.',
                { ms: WINDOWS[prefs.accuracy] * 1000 },
              )}
        </p>
        <h4>{t('Tempo')}</h4>
        <Stepper
          label={t('Start with')}
          value={rules.start}
          unit="%"
          step={5}
          low={SLOWEST}
          high={100}
          onChange={(start) => rule({ start })}
        />
        <Stepper
          label={t('Faster or slower by')}
          value={rules.step}
          unit="%"
          step={rules.step < 5 ? 1 : 5}
          low={1}
          high={20}
          onChange={(step) => rule({ step })}
        />
        <Stepper
          label={t('After passes in a row')}
          value={rules.passes}
          unit="×"
          step={1}
          low={1}
          high={5}
          onChange={(passes) => rule({ passes })}
        />
        <Stepper
          label={t('A piece is learned at')}
          value={rules.goal}
          unit="%"
          step={5}
          low={50}
          high={100}
          onChange={(goal) => rule({ goal })}
        />
        <p>{t('The whole solo always goes up to 100 %.')}</p>
        <h4>{t('Delay of the strokes')}</h4>
        <Stepper
          label={answer === 'guitar' ? t('Of the guitar') : t('Of the taps')}
          value={delay[answer]}
          unit="ms"
          step={5}
          low={-100}
          high={MOST_DELAY}
          onChange={(value) => change({ delay: { ...delay, [answer]: value } })}
        />
        {measuring ? (
          <button
            type="button"
            className="ear-measure on"
            onPointerDown={() => answer === 'tap' && game.strike()}
          >
            {answer === 'guitar' ? t('Play one note on every click') : t('Tap here on every click')} (
            {measuring.taps.length}/{MEASURE_CLICKS})
          </button>
        ) : (
          <button
            type="button"
            className="ear-measure"
            onClick={(event) => {
              event.currentTarget.blur();
              setResult('');
              game.measure((value) => {
                if (value === null) setResult(t('Too few strokes heard. Please try again.'));
                else {
                  change({ delay: { ...delay, [answer]: value } });
                  setResult(t('Measured: {n} ms', { n: value }));
                }
              });
            }}
          >
            {t('Measure')}
          </button>
        )}
        <p role="status">
          {result ||
            t(
              'If you play in time but it says you are early or late, measure once. Loudspeakers over Bluetooth delay the most.',
            )}
        </p>
      </section>
    </div>
  );
}
