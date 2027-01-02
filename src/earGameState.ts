/**
 * The game of learning a solo by ear, without its picture: what is asked and what was played. EarGame.tsx shows it and passes on taps and the notes of the guitar.
 */
import { chordTones, type ChordEvent } from './chords';
import type { Band } from './earBand';
import type { EarSound, Tone } from './earAudio';
import { language, t } from './i18n';
import type { Chord } from './doubleStop';
import {
  learnedIn,
  LEARNED_AT,
  nextPace,
  startPace,
  type Pace,
  type Progress,
  type Tempo,
} from './earProgress';
import { addReading, forget, isHeard, newTake, type StrokeKind, type Take } from './earTake';
import { noteName, tuning } from './music';
import type { HeardNote } from './noteListener';
import {
  cutsAt,
  isClean,
  WIDE_SHARE,
  windowAt,
  type Accuracy,
  noteForStroke,
  placeOf,
  splitSolo,
  voicesOf,
  type EarNote,
  type Grid,
  type Level,
  type PieceLength,
  type Place,
  type Step,
} from './soloEar';
import { pentatonicRoot, type SongKey, type Spot, type Strings } from './soloPosition';

export type EarSolo = {
  notes: EarNote[];
  grid: Grid;
  chords: ChordEvent[];
  /** Open strings, highest first. */
  strings: Strings;
  key: SongKey | null;
  /** Score times of the pieces' first notes where they were set by hand. */
  cuts?: number[];
  /** It is not a solo. */
  what?: 'loop' | 'song';
};
/** Standard tunings by their number of strings, highest first: basses and guitars. */
const STANDARD: Record<number, number[]> = {
  4: [43, 38, 33, 28],
  5: [43, 38, 33, 28, 23],
  6: tuning,
  7: [...tuning, 35],
  8: [...tuning, 35, 30],
};
/**
 * How far a guitar tuned down or up as a whole is from the standard tuning. A dropped lowest string
 * may differ; an open tuning is a way of playing of its own and stays.
 */
export function fromStandard(open: number[]): number {
  const standard = STANDARD[open.length];
  if (!standard) return 0;
  const shift = standard[0] - open[0];
  const others = open.slice(0, -1).some((note, i) => standard[i] - note !== shift);
  return others || Math.abs(shift) > 6 ? 0 : shift;
}
/** The same solo with the same frets, but sounding that many semitones higher. */
export function shifted(solo: EarSolo, by: number): EarSolo {
  if (!by) return solo;
  const move = (note: number) => note + by;
  return {
    ...solo,
    notes: solo.notes.map((note) => ({
      ...note,
      midi: move(note.midi),
      along: note.along.map((other) => ({ ...other, midi: move(other.midi) })),
    })),
    chords: solo.chords.map((chord) => ({
      ...chord,
      root: mod12(move(chord.root)),
      ...(chord.bass === undefined ? {} : { bass: mod12(move(chord.bass)) }),
    })),
    strings: solo.strings.map(move),
    key: solo.key && { ...solo.key, root: mod12(move(solo.key.root)) },
  };
}
export type EarOptions = {
  length: PieceLength;
  level: Level;
  /** Tap the notes, or play them on the guitar. */
  answer: 'tap' | 'guitar';
  /** The string of the wanted note is always shown, not only as a hint. */
  strings: boolean;
  /** How much is told about the next note: its place on the neck, its name, or nothing. */
  help: 'place' | 'names' | 'ear';
  /** What plays along: the recording (without one only the clicks), just the clicks, or chords. */
  backing: 'song' | 'clicks' | 'chords';
  /** How the guitar of the game sounds. */
  guitar: Tone;
  /** How exactly one has to play in time. */
  accuracy: Accuracy;
  /** Searching the notes at one's own pace, or playing them in time; and at which tempo then. */
  mode: 'calm' | 'beat';
  tempo: Tempo;
  /** How fast a piece is played to one who searches its notes (%). */
  listen: number;
  /** The game plays by itself what is asked: at first, and again after so many failures; 0: never. */
  autoListen: number;
  /** After so many seconds of searching, the next note is named and shown; 0: never. */
  reveal: number;
  /** How much later than played a stroke arrives (ms), for each way to answer. */
  delay: { tap: number; guitar: number };
  /** In the flight the next note stands on a board over the ship. */
  board: boolean;
};

/** One pass in time. */
export type Pass = {
  /** Notes hit, with the time (score seconds) of the stroke. */
  hits: Map<number, number>;
  /** Notes struck in time but with another pitch, and which. */
  wrong: Map<number, number>;
  /** Notes struck right but too early or too late, and by how much (s as heard). */
  off: Map<number, number>;
  extra: number;
  /** What was heard, to look at. */
  take: Take;
};
/** `clear`: what was asked is played, and it goes on by itself; `done`: all of it is. */
export type Phase = 'find' | 'time' | 'clear' | 'done';
export type Message = { text: string; tone: '' | 'good' | 'bad' };

/** The pitches of a chord as the second guitar plays it. */
const voicing = (chord: ChordEvent) => chordTones(chord).map((tone) => 45 + mod12(chord.root - 9) + tone);

const mod12 = (value: number) => ((value % 12) + 12) % 12;
/** A look ahead before the first note, so that the 3D view shows it coming. */
const LEAD = 0.5;
/** Pause after a failed pass: the black hole needs its time (s). */
export const FALL = 1.5;
/** Beats further apart than this get soft clicks between them (s). */
const SLOW_BEAT = 0.7;
/** Passes kept to look at. */
const KEPT_TAKES = 8;
/** While searching, the signal of the last seconds is shown. */
const RECENT = 5;
/** Before the game plays by itself, the guitar has to be still for so long (ms). */
export const STILL = 700;
/** So long the praise stays before it goes on by itself (s). */
const PRAISE = 1.5;
/** So much later than the last moment that counts, a note was missed (s). */
const GONE = 0.02;
/** Strokes of the right note this far off are told as too early or too late (s at full tempo). */
const NEAR = 0.45;
/** A guitar note is known only this long after its stroke (s). */
const LISTEN = 0.25;
/** On average this far off the beat is worth a word (s). */
const DRAGGING = 0.05;
/** Clicks when measuring the delay, and the first that count: before them one finds the beat. */
export const MEASURE_CLICKS = 10;
const MEASURE_SKIP = 2;
const MEASURE_GAP = 0.6;

export class EarGameState {
  notes: EarNote[] = [];
  cuts: number[] = [];
  /** The piece being learned, or the first of several. */
  index = 0;
  /** Pieces practised in one go. */
  private span: Step | null = null;
  phase: Phase = 'find';
  /** Notes found so far, from the first one asked for. */
  found = 0;
  message: Message = { text: '', tone: '' };
  /** Something sounds: a replay or a pass. */
  playing = false;
  /** The note sounding in a replay, and the note a pass has reached. */
  sounding = -1;
  reached = 0;
  /** Number of the count-in. */
  count = 0;
  pass: Pass | null = null;
  /** The next note is shown. */
  hint = false;
  /** Its string is shown: the first step of the hint. */
  near = false;
  /** Pieces played right fast enough. */
  learned = new Set<number>();
  private pace: Pace | null = null;
  /** A clean pass: the same once more, but faster. */
  private faster = false;
  /** The spot last tried, if it was wrong. */
  missed: Spot | null = null;
  /** Of two strings wanted together, the one already found. */
  half: number | null = null;
  /** The last note heard from the guitar. */
  heard: number | null = null;
  flash: { spot: Spot; at: number } | null = null;
  measuring: { taps: number[]; done: number | null } | null = null;

  private readonly root: number;
  private clock: { at: number; from: number; speed: number } | null = null;
  /** When the last pass failed (ms), until the next one begins. */
  fell: number | null = null;
  /** Counts up whenever something begins or ends. */
  private turn = 0;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private deaf = 0;
  /** The note just found on the guitar was bent or slid: its pitch may still move. */
  private moved = false;
  /** The last passes, newest last; those of another step are gone. */
  takes: Take[] = [];
  private passes = 0;
  /** The last seconds while searching. */
  recent = newTake([]);
  /** How many of the found notes were just played again, from the first one on. */
  private again = 0;
  /** Failures since the piece was last played by the game. */
  private fails = 0;
  /** When something was last played by the learner (ms). */
  private played = -Infinity;
  private asked = 0;
  /** Since when the next note is searched for (ms); null while the piece is not yet to be played. */
  private searching: number | null = null;
  private paused = false;

  constructor(
    readonly solo: EarSolo,
    public options: EarOptions,
    private readonly sound: EarSound,
    private readonly onChange: () => void,
    piece = 0,
    /** The note to go on with the next time. */
    private readonly onPiece: (note: number) => void = () => {},
    private readonly band: Band | null = null,
    private readonly progress: Progress | null = null,
  ) {
    sound.setTone(options.guitar);
    this.root = solo.key ? pentatonicRoot(solo.key, asNotes(solo.notes)) : 0;
    this.split();
    this.enter(piece < this.pieces ? piece : 0);
    this.begin();
  }

  /** Goes on with the piece of a note, where one stopped the last time. */
  resumeAt(note: number) {
    if (note < this.solo.notes.length) this.enter(this.pieceAt(note));
    this.begin();
  }

  // ---- The solo and its pieces

  private split() {
    const { notes, grid, cuts } = this.solo;
    this.cuts = cuts ? cutsAt(notes, cuts) : splitSolo(notes, this.options.length, grid);
    this.learned = new Set(this.progress?.load(this.cuts));
  }
  get pieces() {
    return this.cuts.length;
  }
  /** What is played in one go. */
  get step(): Step {
    return this.span ?? { from: this.index, to: this.index + 1 };
  }
  get single() {
    return !this.span;
  }
  get whole() {
    return this.step.to - this.step.from === this.pieces;
  }
  private get calm() {
    return this.options.mode === 'calm';
  }
  /** The automatic tempo belongs to what is practised. */
  private get pacing(): Pace {
    const { from, to } = this.step,
      step = `${from}-${to}`;
    return this.pace?.step === step ? this.pace : startPace(step);
  }
  /** Percent of the original tempo when playing in time. */
  get tempo(): number {
    const { tempo } = this.options;
    return tempo === 'auto' ? this.pacing.tempo : tempo;
  }
  /** What the pass just played means for an automatic tempo. */
  private paced(clean: boolean) {
    if (this.options.tempo !== 'auto') return null;
    const { pace, change } = nextPace(this.pacing, clean, this.single);
    this.pace = pace;
    return change;
  }
  /** Keeps which pieces were played right, also where the pass as a whole was not. */
  private learn({ hits, extra }: Pass) {
    if (this.tempo < LEARNED_AT) return;
    const first = this.edge(this.step.from);
    const right = learnedIn(
      this.step,
      (piece) => this.edge(piece),
      (note) => !hits.has(note - first),
      extra,
      this.options.accuracy,
    ).filter((piece) => !this.learned.has(piece));
    if (!right.length) return;
    for (const piece of right) this.learned.add(piece);
    this.progress?.save(this.cuts, [...this.learned]);
  }
  /** Index of the first note of a piece in the solo. */
  edge(piece: number) {
    return this.cuts[piece] ?? this.solo.notes.length;
  }
  /** The piece a note of the whole solo belongs to. */
  private pieceAt(note: number) {
    return Math.max(0, this.cuts.filter((cut) => cut <= note).length - 1);
  }
  /** The piece a note of `notes` belongs to. */
  pieceOf(note: number) {
    let piece = this.step.from;
    while (piece + 1 < this.step.to && this.edge(piece + 1) - this.edge(this.step.from) <= note) piece++;
    return piece;
  }
  notesOf(piece: number) {
    return this.solo.notes.slice(this.edge(piece), this.edge(piece + 1));
  }
  private places = new Map<string, Place>();
  /** Where a piece lies on the neck and which notes it could be. */
  placeOf(piece: number): Place {
    const key = `${piece}|${this.options.level}`;
    let place = this.places.get(key);
    if (!place) {
      const { strings, key: songKey } = this.solo;
      place = placeOf(this.notesOf(piece), strings, songKey, this.root, this.options.level);
      this.places.set(key, place);
    }
    return place;
  }
  /** The piece the player is in right now: the neck shows its place. */
  get piece() {
    const note = this.pass ? this.reached : this.sounding >= 0 ? this.sounding : this.calm ? this.found : 0;
    return this.pieceOf(note);
  }
  /** Score seconds right now while something sounds. */
  /** When loose, a right note may come nearly as late as the next one: its pitch tells it apart. */
  private get share() {
    const { answer, accuracy } = this.options;
    return answer === 'guitar' && accuracy === 'loose' ? WIDE_SHARE : undefined;
  }
  /** How much later than played the guitar's signal arrives here (ms). */
  get lag() {
    return this.options.delay[this.options.answer] + this.sound.latency() * 1000;
  }
  timeAt(now: number): number | null {
    return this.clock && this.clock.from + ((now - this.clock.at) / 1000) * this.clock.speed;
  }
  /** The score time that comes out of the speakers at `now`. */
  heardAt(now: number): number | null {
    return this.timeAt(now - this.sound.latency() * 1000);
  }
  /** Score seconds per second as heard, while something plays. */
  get clockSpeed() {
    return this.clock?.speed ?? 1;
  }
  pitch(spot: Spot) {
    return this.solo.strings[spot.string] + spot.fret;
  }
  /** The root of the pentatonic, marked on the neck. */
  isRoot(spot: Spot) {
    return this.solo.key !== null && mod12(this.pitch(spot)) === mod12(this.root);
  }
  // ---- Changes from outside

  setOptions(options: EarOptions) {
    const before = this.options;
    this.options = options;
    this.sound.setTone(options.guitar);
    const { from, to } = this.step;
    if (options.length !== before.length && !this.solo.cuts) {
      const note = this.edge(from);
      this.split();
      this.places.clear();
      this.enter(this.pieceAt(note));
    } else if (options.mode !== before.mode) {
      this.enter(from, to);
      this.begin();
    } else if (options.tempo !== before.tempo) {
      this.pace = null;
      if (this.calm) return this.onChange();
      this.enter(from, to);
      this.say(t('Tempo {n} %', { n: this.tempo }));
    } else if (options.listen !== before.listen) {
      if (this.calm && this.playing && !this.measuring) this.listen();
    } else if (options.level !== before.level && this.phase === 'find') this.enter(from, to);
    else if (options.answer !== before.answer) this.halt();
    this.onChange();
  }
  /** Practises pieces `from` up to before `to` in one go; several come around again like a loop. */
  choose(from: number, to: number) {
    this.enter(from, to);
    this.begin();
    this.onChange();
  }
  restart() {
    this.pace = null;
    if (this.span) this.choose(this.span.from, this.span.to);
    else this.choose(0, 1);
  }
  /** Stands at the start of a piece, or of several. */
  private enter(from: number, to = from + 1) {
    this.halt();
    this.index = from;
    this.span = to - from > 1 ? { from, to } : null;
    if (this.single) this.onPiece(this.edge(from));
    this.notes = this.solo.notes.slice(this.edge(from), this.edge(to));
    this.missed = null;
    this.heard = null;
    this.phase = this.calm ? 'find' : 'time';
    // Shown, but played by the learner all the same.
    const given = this.calm && this.options.level === 'easy' && this.notes.length > 1;
    this.half = null;
    this.hint = given;
    this.near = false;
    this.found = this.calm ? 0 : this.notes.length;
    this.again = 0;
    this.takes = [];
    this.passes = 0;
    this.recent = newTake([]);
    this.say(
      this.whole && this.span
        ? this.solo.what === 'song'
          ? t('Now the whole song in one go.')
          : this.solo.what
            ? t('Now the whole loop in one go.')
            : t('Now the whole solo in one go.')
        : this.span
          ? t('Now pieces {from} to {to} together.', { from: from + 1, to })
          : !this.calm
            ? t('Play the notes in time.')
            : given
              ? t('The first note is shown. Listen to the piece.')
              : t('Listen to the piece.'),
    );
    this.fails = 0;
    this.searching = null;
  }
  /** Something new: it is played once. */
  private begin() {
    if (this.options.autoListen) this.whenStill(() => this.listen(), 0.9);
  }
  /** All of it was played right: on to the next piece; several, or what gets faster, come around again. */
  private cleared(faster = false) {
    const { from, to } = this.step;
    this.fails = 0;
    this.faster = faster;
    if (faster) {
      // It is not through yet.
    } else if (this.whole || (this.single && to === this.pieces)) {
      this.phase = 'done';
      if (this.single) this.onPiece(0);
      this.say(
        this.solo.what === 'song'
          ? t('You are through! You played the whole song.')
          : this.solo.what
            ? t('You are through! You played the whole loop.')
            : t('You are through! You played the whole solo.'),
        'good',
      );
      return this.onChange();
    }
    this.phase = 'clear';
    this.say(
      faster
        ? t('Clean, now {n} %', { n: this.tempo })
        : this.span
          ? t('Pieces {from} to {to} done! Once more.', { from: from + 1, to })
          : t('Piece {n} done!', { n: to }),
      'good',
    );
    this.whenStill(() => {
      const again = !!this.span || this.faster;
      this.advance();
      if (!again && this.options.autoListen) this.listen();
      else if (!this.calm) this.play();
    }, PRAISE);
    this.onChange();
  }
  private advance() {
    const { from, to } = this.step,
      { takes, passes, message } = this;
    if (this.faster) {
      this.enter(from, to);
      Object.assign(this, { takes, passes, message, faster: false });
    } else if (this.span) this.enter(from, to);
    else this.enter(to);
    this.onChange();
  }
  /** Meanwhile (the settings are open) nothing begins by itself. */
  pause(paused: boolean) {
    this.paused = paused;
  }
  /** Runs it after some seconds, but not into what the learner is playing; the newest wins. */
  private whenStill(run: () => void, seconds: number) {
    const asked = ++this.asked;
    const look = () => {
      if (asked !== this.asked) return;
      if (this.paused || performance.now() - this.played < STILL) this.later(look, 0.2);
      else run();
    };
    this.later(look, seconds);
  }
  /** Tells the next note once it was searched for long enough. */
  private revealLater(anew: boolean) {
    const { reveal } = this.options;
    const now = performance.now();
    if (anew || this.searching === null) this.searching = now;
    if (!reveal || this.phase !== 'find' || this.playing || this.hint) return;
    const { found, searching } = this;
    const look = () => {
      if (this.phase !== 'find' || this.found !== found || this.searching !== searching) return;
      if (this.paused) return this.later(look, 0.2);
      this.hint = true;
      this.onChange();
    };
    const left = reveal - (now - searching!) / 1000;
    if (left > 0) this.later(look, left);
    else this.hint = true;
  }
  /** Something went wrong; whether it is time to hear the piece again. */
  private failed() {
    const { autoListen } = this.options;
    if (!autoListen || ++this.fails < autoListen) return false;
    this.fails = 0;
    return true;
  }
  /** Ends whatever sounds. */
  stop() {
    const was = this.pass;
    this.halt();
    if (this.phase === 'clear') return this.advance();
    if (was) this.say(t('Paused'));
    this.onChange();
  }
  dispose() {
    this.halt();
    this.sound.close();
  }

  private say(text: string, tone: Message['tone'] = '') {
    this.message = { text, tone };
  }
  private halt() {
    this.turn++;
    this.fell = null;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.sound.stop();
    this.band?.stop();
    this.clock = null;
    this.playing = false;
    this.sounding = -1;
    this.reached = 0;
    this.count = 0;
    this.pass = null;
    this.measuring = null;
  }
  private later(run: () => void, seconds: number) {
    const timer = setTimeout(
      () => {
        this.timers.delete(timer);
        run();
      },
      Math.max(0, seconds * 1000),
    );
    this.timers.add(timer);
  }

  // ---- Listening

  /** Score time at which the last note of the step ends. */
  private get end() {
    const last = this.notes[this.notes.length - 1];
    return last.time + last.duration;
  }
  /** Goes on once the guitar can sound, unless something else was asked for by then. */
  private waits(goOn: () => void): boolean {
    const loading = this.sound.loading();
    if (!loading) return false;
    const turn = this.turn;
    void loading.then(() => {
      if (turn === this.turn) goOn();
    });
    return true;
  }
  private playChords(from: number, to: number, at: (time: number) => number, speed: number) {
    if (this.options.backing !== 'chords') return;
    const { chords } = this.solo;
    chords.forEach((chord, i) => {
      const start = Math.max(from, chord.time),
        end = Math.min(to, chords[i + 1]?.time ?? Infinity);
      if (end - start < 0.05) return;
      this.sound.chord(voicing(chord), at(start), (end - start) / speed);
    });
  }
  private strum(note: EarNote, at: number, length: number, volume: number, legato = false) {
    // Two strings together are not much louder than one.
    const each = note.along.length ? volume * 0.8 : volume;
    for (const voice of voicesOf(note))
      if (note.dead) this.sound.thud(voice.midi, at, each);
      else
        this.sound.pluck(
          voice.midi + (voice.harmonic ?? 0),
          at,
          length,
          each,
          glideOf(voice, length),
          legato,
          note.palm,
        );
  }
  /** Plays the piece; while searching, the notes stay unnamed. In time, `goOn` lets a pass follow. */
  /** Plays what is asked for; in time, the pass follows. */
  listen() {
    this.replay(() => {
      if (!this.calm) return this.play();
      if (this.phase !== 'find') return;
      this.revealLater(true);
      if (this.notes[this.found].dead) this.say(this.deadHint());
      else if (this.notes[this.found].bend) this.say(this.bendHint());
      else
        this.say(
          this.found > 0
            ? t('Go on with note {n}.', { n: this.found + 1 })
            : this.options.answer === 'guitar'
              ? t('Your turn: play the notes.')
              : t('Your turn: which notes were they?'),
        );
    });
  }
  private replay(then?: () => void) {
    this.halt();
    this.sound.resume();
    if (this.waits(() => this.replay(then))) return;
    const speed = (this.calm ? this.options.listen : this.tempo) / 100;
    const from = this.notes[0].time,
      start = this.sound.now() + LEAD;
    const at = (time: number) => start + (time - from) / speed;
    this.playing = true;
    this.clock = { at: performance.now() + LEAD * 1000, from, speed };
    this.playChords(from, this.end, at, speed);
    this.notes.forEach((note, i) => {
      const before = this.notes[i - 1];
      const legato = !!before?.tied && before.string === note.string;
      this.strum(note, at(note.time), note.duration / speed, 0.5, legato);
      this.later(
        () => {
          this.sounding = i;
          this.onChange();
        },
        LEAD + (note.time - from) / speed,
      );
    });
    this.later(
      () => {
        this.halt();
        this.deaf = performance.now() + 300;
        then?.();
        this.onChange();
      },
      LEAD + 0.05 + (this.end - from) / speed,
    );
    this.onChange();
  }

  // ---- Finding the notes

  /** Tries a spot on the neck; once all are found it only sounds. */
  pick(spot: Spot) {
    if (this.pass || this.measuring) return;
    this.played = performance.now();
    const midi = this.pitch(spot);
    if (this.phase !== 'find') {
      if (this.playing) return;
      this.sound.resume();
      this.sound.pluck(midi, this.sound.now(), 1, 0.6);
      return;
    }
    this.halt();
    this.sound.resume();
    const wanted = this.notes[this.found];
    // Only the string matters: where it is damped makes no difference.
    if (wanted.dead) {
      const right = voicesOf(wanted).some((voice) => voice.string === spot.string);
      if (right) this.strum(wanted, this.sound.now(), 0.1, 0.6);
      else this.sound.thud(midi, this.sound.now(), 0.6);
      return right ? this.judge(wanted.midi, spot) : this.notDead(spot);
    }
    if (wanted.along.length && this.pickVoice(wanted, midi, spot)) return;
    // The right note sounds as the solo plays it, with its bend.
    if (midi === wanted.midi && (wanted.glide || wanted.harmonic))
      this.strum(wanted, this.sound.now(), Math.max(0.9, wanted.duration), 0.6);
    else this.sound.pluck(midi, this.sound.now(), 1, 0.6);
    this.judge(midi, spot);
  }
  /** Two strings are wanted: they are tapped one after the other. Whether the tap was one of them. */
  private pickVoice(wanted: EarNote, midi: number, spot: Spot): boolean {
    const voices = voicesOf(wanted);
    if (!voices.some((voice) => voice.midi === midi)) return false;
    if (this.half === null || this.half === midi) {
      this.half = midi;
      this.missed = null;
      this.flash = { spot, at: performance.now() };
      this.sound.pluck(midi, this.sound.now(), 1, 0.6);
      this.say(t('Right. A second string sounds with it: find that one, too.'), 'good');
      this.revealLater(false);
      this.onChange();
      return true;
    }
    this.strum(wanted, this.sound.now(), Math.max(0.9, wanted.duration), 0.6);
    this.judge(wanted.midi, spot);
    return true;
  }
  /** Strings struck together that the guitar may play now, the likeliest first. */
  chordsNow(now: number): Chord[] {
    if (this.pass) {
      const time = this.timeAt(now - this.lag);
      if (time === null) return [];
      const { speed } = this.clock!;
      return this.notes
        .filter((note, i) => note.along.length && !note.dead && !this.pass!.hits.has(i))
        .map((note) => ({ note, off: Math.abs(note.time - time) / speed }))
        .filter(({ off }) => off < NEAR / speed + LISTEN)
        .sort((a, b) => a.off - b.off)
        .map(({ note }) => voicesOf(note));
    }
    if (this.phase !== 'find') return [];
    return this.notes
      .slice(0, this.found + 1)
      .filter((note) => note.along.length && !note.dead)
      .reverse()
      .map(voicesOf);
  }
  /** Whether a spot is the one already found of two strings. */
  isHalf(spot: Spot) {
    return (
      this.phase === 'find' &&
      this.half !== null &&
      this.pitch(spot) === this.half &&
      voicesOf(this.notes[this.found]).some((voice) => voice.string === spot.string)
    );
  }
  /** A damped string may be played now. */
  deadNow(now: number): boolean {
    if (this.pass) {
      const time = this.timeAt(now - this.lag);
      if (time === null) return false;
      const { speed } = this.clock!;
      return this.notes.some((note) => note.dead && Math.abs(note.time - time) < NEAR + LISTEN * speed);
    }
    return this.phase === 'find' && this.notes.slice(0, this.found + 1).some((note) => note.dead);
  }
  private deadHint() {
    return t('Note {n} is a dead note: damp the string marked x and strike it.', { n: this.found + 1 });
  }
  /** Something else than the dead note that is wanted. */
  private notDead(spot: Spot | null) {
    this.missed = spot;
    this.say(this.deadHint());
    this.onChange();
  }
  /** What to do about a bent note: neither its end nor the way there is what is asked. */
  private bendHint() {
    const n = this.found + 1,
      how = bendSize(this.notes[this.found].bend ?? 0);
    return this.options.answer === 'guitar'
      ? t('Note {n} is bent up {how}: play it with the bend.', { n, how })
      : t('Note {n} is bent up {how}: tap the fret where the bend starts.', { n, how });
  }
  /** A note of the guitar while a bent note is wanted: found once the bend arrives. */
  private judgeBend(note: HeardNote) {
    const { midi, bend = 0 } = this.notes[this.found];
    // Loose: a bend that nearly gets there, or a little too far, will do.
    const spare = this.options.accuracy === 'loose' && bend >= 2 ? 1 : 0;
    if (Math.abs(note.midi - midi - bend) <= spare) return this.judge(midi, null);
    if (!note.legato && this.repeated(note.midi) >= 0) return this.judge(note.midi, null);
    // On its way up.
    if (note.legato || (note.midi > midi && note.midi < midi + bend)) return this.onChange();
    if (note.midi !== midi) return this.judge(note.midi, null);
    this.missed = null;
    this.say(t('Right start. Now bend it up.'), 'good');
    this.onChange();
  }
  /** Which found note this is in a run from the first one on; -1 when it is none. */
  private repeated(midi: number): number {
    const same = (i: number) =>
      i < this.found &&
      !this.notes[i].dead &&
      (midi === this.notes[i].midi || midi === this.notes[i].midi + (this.notes[i].bend ?? 0));
    // In a run from the first note, dead ones may be left out.
    while (this.again < this.found && this.notes[this.again].dead) this.again++;
    // In a run from the start of the piece, or of all of it.
    const first = this.edge(this.pieceOf(this.found)) - this.edge(this.step.from);
    return [this.again, first, 0].find(same) ?? -1;
  }
  private judge(midi: number, spot: Spot | null) {
    const wanted = this.notes[this.found];
    this.half = null;
    const repeated = wanted.dead && midi === wanted.midi ? -1 : this.repeated(midi);
    this.again = repeated + 1;
    if (midi === wanted.midi) {
      this.fails = 0;
      this.asked++;
      this.hint = this.near = false;
      this.moved = !!wanted.glide;
      this.missed = null;
      // The same note on another string counts too, but shows where the solo plays it.
      this.flash = { spot: wanted, at: performance.now() };
      this.found++;
      if (this.found === this.notes.length) return this.cleared();
      const next = this.notes[this.found];
      const hint = next.dead ? ` ${this.deadHint()}` : next.bend ? ` ${this.bendHint()}` : '';
      this.say(hint ? `${t('Right')}.${hint}` : t('Right'), 'good');
      this.revealLater(true);
    } else if (repeated >= 0) {
      // Starting over to get to the wanted note is no mistake. The first note may also be a try,
      // so it still tells where to look.
      this.missed = null;
      const n = repeated + 1,
        next = this.found + 1;
      this.say(
        n === this.found
          ? midi < wanted.midi
            ? t('Note {n} again. Note {next} is higher.', { n, next })
            : t('Note {n} again. Note {next} is lower.', { n, next })
          : t('Note {n} again. Play on up to note {next}.', { n, next }),
      );
      this.revealLater(false);
    } else {
      this.missed = spot;
      const higher = midi < wanted.midi;
      if (spot && wanted.bend && midi === wanted.midi + wanted.bend)
        this.say(t('That is where the bend ends. Look for the fret where it starts.'), 'bad');
      else if (mod12(midi) === mod12(wanted.midi))
        this.say(
          higher
            ? t('Right note, but wanted an octave higher.')
            : t('Right note, but wanted an octave lower.'),
          'bad',
        );
      else this.say(higher ? t('The note is higher.') : t('The note is lower.'), 'bad');
      this.revealLater(false);
      if (this.failed()) this.whenStill(() => this.listen(), 0.9);
    }
    this.onChange();
  }
  showHint() {
    if (this.phase !== 'find') return;
    this.halt();
    this.missed = null;
    if (!this.near && !this.options.strings) {
      this.near = true;
      this.say(stringHint(this.solo.strings, this.notes[this.found]));
      this.revealLater(true);
    } else {
      this.hint = true;
      this.say(t('This is where the next note lies.'));
    }
    this.onChange();
  }
  /** The next note is shown. */
  get shown() {
    return (
      this.phase === 'find' && (this.hint || this.options.help === 'place' || !!this.notes[this.found].dead)
    );
  }
  /** The name stands on a note before it is found. */
  namedAt(note: number) {
    return this.options.help !== 'ear' || (this.phase === 'find' && this.hint && note === this.found);
  }
  /** The note to play next when its place shall be seen, also in time; -1 when it shall not. */
  nextShown(now = performance.now()): number {
    if (this.shown) return this.found;
    const { pass } = this;
    if (!pass) return -1;
    const next = this.notes.findIndex((_, i) => !pass.hits.has(i) && !this.isGone(i, now));
    // Where a dead note is struck cannot be found by ear.
    return this.options.help === 'place' || this.notes[next]?.dead ? next : -1;
  }
  /** The string of the next note, once it may be seen. */
  get shownString(): number | null {
    return this.phase === 'find' && (this.shown || this.near || this.options.strings)
      ? this.notes[this.found].string
      : null;
  }

  // ---- Playing in time

  play() {
    this.halt();
    this.sound.resume();
    if (this.waits(() => this.play())) return;
    this.phase = 'time';
    this.half = null;
    this.found = this.notes.length;
    const { grid } = this.solo;
    const speed = this.tempo / 100;
    const first = this.notes[0],
      LOOSE = 0.12;
    // A bar of clicks up to the first note, on the beats of the score.
    const beatFrom = Math.ceil((first.at - grid.bar - LOOSE) / grid.beat);
    const from = grid.toTime(beatFrom * grid.beat);
    const lead = 0.25,
      start = this.sound.now() + lead;
    const at = (time: number) => start + (time - from) / speed;
    const wait = (time: number) => lead + (time - from) / speed;
    this.passes++;
    const take = newTake(this.notes, this.passes, speed, windowAt(this.options.accuracy, speed), this.share);
    this.takes = [...this.takes.filter(isHeard), take].slice(-KEPT_TAKES);
    const pass: Pass = { hits: new Map(), wrong: new Map(), off: new Map(), extra: 0, take };
    this.pass = pass;
    this.playing = true;
    this.clock = { at: performance.now() + lead * 1000, from, speed };
    // The recording plays from the count-in on; then its drums keep the time, not the clicks.
    const band =
      this.options.backing === 'song' &&
      !!this.band?.start((now) => this.timeAt(now - this.sound.latency() * 1000), from, this.end, speed);
    for (let beat = beatFrom, n = 1; ; beat++) {
      const units = beat * grid.beat,
        time = grid.toTime(units);
      if (time >= this.end - 0.02) break;
      const before = units < first.at - LOOSE;
      if (band && !before) break;
      this.sound.click(at(time), before ? n === 1 : mod(units, grid.bar) < 0.01);
      // Beats far apart are hard to keep: soft clicks between them.
      const parts = grid.beat % 3 ? 2 : 3,
        gap = grid.toTime(units + grid.beat) - time;
      if (gap / speed > SLOW_BEAT)
        for (let part = 1; part < parts; part++)
          this.sound.click(at(time + (gap * part) / parts), false, true);
      if (before) {
        const number = n++;
        this.later(() => {
          this.count = number;
          this.onChange();
        }, wait(time));
      }
    }
    this.later(
      () => {
        this.count = 0;
        this.onChange();
      },
      wait(grid.toTime(first.at - 0.5)),
    );
    this.playChords(first.time, this.end, at, speed);
    this.notes.forEach((note, i) => {
      this.later(
        () => {
          this.reached = i;
          this.onChange();
        },
        wait(grid.toTime(note.at - 1)),
      );
      // Then it is clear whether it was hit.
      this.later(this.onChange, wait(note.time) + this.tolerance);
    });
    this.later(
      () => this.finish(),
      Math.max(wait(this.end), wait(this.notes[this.notes.length - 1].time) + this.tolerance),
    );
    this.onChange();
  }
  /** How long after a note a stroke for it may still arrive (s). */
  private get tolerance() {
    const { answer, delay, accuracy } = this.options;
    return (
      windowAt(accuracy, this.tempo / 100) +
      GONE +
      Math.max(0, delay[answer]) / 1000 +
      (answer === 'guitar' ? LISTEN : 0)
    );
  }
  /** Whether a note went by without being hit. */
  isGone(note: number, now: number): boolean {
    if (!this.pass || this.pass.hits.has(note)) return false;
    const time = this.timeAt(now);
    return time !== null && (time - this.notes[note].time) / this.clock!.speed > this.tolerance - 0.01;
  }
  /** Something was played at `now`: a tap (only its moment counts) or a note of the guitar. */
  strike(now = performance.now(), note?: HeardNote) {
    if (this.measuring) return this.measured(now);
    const { pass, clock, notes } = this;
    if (!pass || !clock) return;
    const { accuracy } = this.options;
    const time = this.timeAt(now - this.lag)!;
    const right = (i: number) => !note || fitsNote(notes[i], note, accuracy);
    const open = (i: number) => !pass.hits.has(i);
    const find = (which: (i: number) => boolean, share?: number) =>
      noteForStroke(notes, which, time, clock.speed, windowAt(accuracy, clock.speed), share);
    const mark = (kind: StrokeKind, on: number) =>
      pass.take.strokes.push({
        time,
        midi: note && !note.dead && !notes[on]?.dead ? note.midi : null,
        kind,
        note: on,
      });
    let hit = find((i) => open(i) && right(i), this.share);
    // Loose: a dead note that still sounds a little will do.
    if (hit < 0 && note && !note.legato && accuracy === 'loose')
      hit = find((i) => open(i) && !!notes[i].dead, this.share);
    if (hit >= 0) {
      // Whatever sounded just before, the right note came in time after all.
      if (pass.wrong.delete(hit) || pass.off.delete(hit)) pass.extra++;
      pass.hits.set(hit, time);
      mark('hit', hit);
      this.flash = { spot: notes[hit], at: performance.now() };
      if (!note) this.strum(notes[hit], this.sound.now(), notes[hit].duration / clock.speed, 0.6);
    } else if (!note?.legato && !note?.dead) {
      // A hammer-on or bend on the way to a note is neither wrong nor too much.
      const other = note ? find((i) => open(i) && !pass.wrong.has(i)) : -1;
      // A string that rattles or is hit twice: the note itself was right.
      const again = note ? find(right) : -1;
      if (again >= 0 && pass.hits.has(again)) return;
      const late = (i: number) => (time - notes[i].time) / clock.speed;
      // The right note at the wrong moment, not another one played wrong.
      const near = notes.reduce(
        (best, _, i) =>
          open(i) &&
          right(i) &&
          !pass.off.has(i) &&
          Math.abs(late(i)) < NEAR / clock.speed &&
          (best < 0 || Math.abs(late(i)) < Math.abs(late(best)))
            ? i
            : best,
        -1,
      );
      if (near >= 0) {
        pass.off.set(near, late(near));
        mark('off', near);
      } else if (other >= 0) {
        pass.wrong.set(other, note!.midi);
        mark('wrong', other);
      } else if (time > notes[0].time - 0.3 * clock.speed) {
        pass.extra++;
        mark('extra', -1);
        if (!note) this.sound.click(this.sound.now(), false);
      }
    }
    this.onChange();
  }
  private finish() {
    const pass = this.pass!,
      speed = this.clock!.speed,
      count = this.notes.length,
      missed = count - pass.hits.size;
    const early =
      [...pass.hits].reduce((sum, [i, time]) => sum + (time - this.notes[i].time) / speed, 0) /
      (pass.hits.size || 1);
    this.halt();
    if (!pass.hits.size && !pass.wrong.size && !pass.off.size && !pass.extra) {
      this.say(t('Nothing heard. Press Play along when you are ready.'));
      return this.onChange();
    }
    const clean = isClean(count, missed, pass.extra, this.options.accuracy);
    this.learn(pass);
    const change = this.paced(clean);
    if (clean) return this.cleared(change === 'faster');
    const why = this.why(pass);
    const what = missed ? t('{n} of {count} notes missed', { n: missed, count }) : t('A stroke too many');
    const how =
      why || !pass.hits.size || Math.abs(early) < DRAGGING
        ? ''
        : `, ${early < 0 ? t('rather early') : t('rather late')}`;
    const slower = change === 'slower' ? `. ${t('A little slower, now {n} %', { n: this.tempo })}` : '';
    this.say(what + how + why + slower, 'bad');
    // The next pass follows by itself: hands stay on the guitar.
    this.playing = true;
    this.fell = performance.now();
    if (this.failed()) this.whenStill(() => this.listen(), FALL);
    else this.later(() => this.play(), FALL);
    this.onChange();
  }
  /** What was wrong with the first note missed. */
  private why({ hits, wrong, off }: Pass): string {
    const i = this.notes.findIndex((_, note) => !hits.has(note));
    if (i < 0) return '';
    const n = i + 1,
      late = off.get(i),
      heard = wrong.get(i);
    const ms = Math.round(Math.abs(late ?? 0) * 100) * 10;
    // One string of two sounds right by itself, but the other one is missing.
    const half =
      heard !== undefined && voicesOf(this.notes[i]).some((voice) => mod12(voice.midi - heard) === 0);
    const reason = this.notes[i].dead
      ? t('Note {n}: the dead note (x) was not heard', { n })
      : late !== undefined
        ? late < 0
          ? t('Note {n}: {ms} ms too early', { n, ms })
          : t('Note {n}: {ms} ms too late', { n, ms })
        : half
          ? t('Note {n}: only one of the two strings heard', { n })
          : heard !== undefined
            ? t('Note {n}: heard {heard}, not {wanted}', {
                n,
                heard: noteName(heard),
                wanted: noteName(this.notes[i].midi),
              })
            : t('Note {n}: not heard', { n });
    return `. ${reason}`;
  }

  // ---- The guitar

  /** The guitar's signal, kept to be shown: `midi` its pitch, `levels` since the last call. */
  watch(midi: number | null, levels: number[], now = performance.now()) {
    if (this.options.answer !== 'guitar') return;
    if (midi !== null) this.played = performance.now();
    if (this.pass) {
      const time = this.timeAt(now - this.lag)!;
      if (time > this.notes[0].time - 1) addReading(this.pass.take, time, midi, levels);
    } else if (this.phase === 'find') {
      addReading(this.recent, now / 1000, midi, levels);
      forget(this.recent, now / 1000 - RECENT);
    }
  }
  hear(note: HeardNote) {
    if (this.options.answer !== 'guitar') return;
    this.heard = note.dead ? null : note.midi;
    if (this.phase === 'find')
      this.recent.strokes.push({ time: note.time / 1000, midi: this.heard, kind: 'heard', note: -1 });
    if (this.phase === 'find' && !this.playing && !this.measuring) {
      const wanted = this.notes[this.found];
      if (performance.now() > this.deaf && (note.dead || wanted.dead)) {
        // Played on its own it is the wanted one; else it is part of a run from the first note.
        if (note.dead) {
          if (wanted.dead) return this.judge(wanted.midi, null);
        } else if (!note.legato) {
          if (this.repeated(note.midi) >= 0) return this.judge(note.midi, null);
          return this.notDead(null);
        }
        return this.onChange();
      }
      note = asFretted(wanted, note);
    }
    if (
      this.phase === 'find' &&
      !this.playing &&
      !note.chord &&
      !note.legato &&
      performance.now() > this.deaf
    ) {
      const wanted = this.notes[this.found];
      // Only one of two strings: right, but not all of it.
      if (wanted.along.length && voicesOf(wanted).some((voice) => mod12(voice.midi - note.midi) === 0)) {
        this.missed = null;
        this.say(t('Right, but two strings sound together here. Play both.'));
        return this.onChange();
      }
    }
    if (this.pass || this.measuring) {
      if (this.pass || !note.legato) this.strike(note.time, note);
    } else if (this.phase === 'find' && !this.playing && performance.now() > this.deaf) {
      if (!note.legato) this.moved = false;
      // Letting a bend down again is no new note.
      if (note.legato && this.moved) return this.onChange();
      if (this.notes[this.found].bend) return this.judgeBend(note);
      // Sliding or bending up to a note passes others on the way.
      if (note.legato && note.midi !== this.notes[this.found].midi) {
        // A hammered note goes on with a run from the first note.
        if (this.again && this.repeated(note.midi) === this.again) this.judge(note.midi, null);
        return this.onChange();
      }
      this.judge(note.midi, null);
    } else this.onChange();
  }
  get heardName() {
    return this.heard === null ? '' : noteName(this.heard);
  }

  // ---- Measuring the delay

  /** Clicks to play along with; how late the strokes arrive is the device's delay. */
  measure(done: (delay: number | null) => void) {
    this.halt();
    this.sound.resume();
    const lead = 0.4,
      start = this.sound.now() + lead;
    this.measuring = { taps: [], done: null };
    this.playing = true;
    this.clock = { at: performance.now() + lead * 1000, from: 0, speed: 1 };
    for (let i = 0; i < MEASURE_CLICKS; i++) this.sound.click(start + i * MEASURE_GAP, i % 4 === 0);
    this.later(
      () => {
        const delay = delayOf(this.measuring?.taps ?? []);
        this.halt();
        done(delay);
        this.onChange();
      },
      lead + MEASURE_CLICKS * MEASURE_GAP + 0.3,
    );
    this.onChange();
  }
  private measured(now: number) {
    const time = this.timeAt(now - this.sound.latency() * 1000);
    if (time !== null) this.measuring?.taps.push(time);
    this.onChange();
  }
}

/** Where to look for a note: its string, or those of its voices. */
export const stringHint = (open: Strings, note: EarNote) =>
  t('Look on string {list}.', {
    list: voicesOf(note)
      .map(({ string }) => `${string + 1} (${noteName(open[string])})`)
      .join(' + '),
  });
/** How far a bend goes, in words. */
export const bendSize = (semitones: number) =>
  semitones === 1
    ? t('a half step')
    : semitones === 2
      ? t('a whole step')
      : t('{n} whole steps', { n: String(semitones / 2).replace('.', language() === 'de' ? ',' : '.') });

const mod = (value: number, by: number) => ((value % by) + by) % by;

/** Whether what was heard is the note: both strings where there are two; when loose, one will do. */
export function fitsNote(note: EarNote, heard: HeardNote, accuracy: Accuracy) {
  if (note.dead || heard.dead) return !!note.dead && !!heard.dead;
  if (!note.along.length || heard.chord) return reaches(note, asFretted(note, heard).midi);
  return accuracy === 'loose' && voicesOf(note).some((voice) => reaches(voice, heard.midi));
}
/**
 * A harmonic sounds above the fretted note, and often both are heard: either counts, in any octave,
 * and is handed on as the fretted one.
 */
export function asFretted(note: EarNote, heard: HeardNote): HeardNote {
  const { midi, bend = 0, harmonic } = note;
  if (!harmonic || heard.dead) return heard;
  for (const above of [harmonic, 0]) {
    const up = mod12(heard.midi - midi - above);
    if (up <= bend) return { ...heard, midi: midi + up };
  }
  return heard;
}
/** Whether a note may sound as `midi` while it is played, in any octave. */
export function reaches(note: Pick<EarNote, 'midi' | 'glide'>, midi: number) {
  const steps = (note.glide ?? []).map((point) => point[1]);
  const low = note.midi + Math.floor(Math.min(0, ...steps) + 0.25),
    high = note.midi + Math.ceil(Math.max(0, ...steps) - 0.25);
  return mod12(midi - low) <= high - low;
}

/** Vibrato: how often a second and how far (semitones). */
const SHAKES = 5.5;
const SHAKE = 0.3;
/** How a note's pitch moves over `length` seconds. */
export function glideOf(
  { glide, vibrato }: Pick<EarNote, 'glide' | 'vibrato'>,
  length: number,
): [number, number][] | undefined {
  if (glide) return glide.map(([part, semitones]) => [part * length, semitones]);
  if (!vibrato) return undefined;
  const points: [number, number][] = [
    [0, 0],
    [0.12, 0],
  ];
  for (let i = 0; 0.12 + (i + 0.5) / (2 * SHAKES) < length; i++)
    points.push([0.12 + (i + 0.5) / (2 * SHAKES), i % 2 ? 0 : SHAKE]);
  return points;
}

/** pentatonicRoot only looks at pitches and lengths. */
const asNotes = (notes: EarNote[]) =>
  notes
    .filter((note) => !note.dead)
    .map(({ midi, time, duration }) => ({ midi, time, duration, velocity: 1, track: 0 }));

/** The usual distance (ms) of strokes to the clicks; null without enough of them. */
export function delayOf(taps: number[]): number | null {
  const off = taps
    .map((time) => ({ click: Math.round(time / MEASURE_GAP - 0.1), time }))
    .filter(({ click }) => click >= MEASURE_SKIP && click < MEASURE_CLICKS)
    .map(({ click, time }) => (time - click * MEASURE_GAP) * 1000)
    .sort((a, b) => a - b);
  if (off.length < 4) return null;
  return Math.max(-100, Math.min(350, Math.round(off[off.length >> 1])));
}
