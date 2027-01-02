/**
 * The rocker's jump game without its picture: every right note of the solo is a jump to the next
 * amplifier, a wrong one sends the rocker tumbling back. RockerView.tsx shows it and passes on taps
 * and the notes of the guitar, rockerScene.ts draws it.
 */
import { chordTones, type ChordEvent } from './chords';
import type { Band } from './earBand';
import type { Chord } from './doubleStop';
import type { EarSound, Held } from './earAudio';
import {
  asFretted,
  bendSize,
  fitsNote,
  glideOf,
  STILL,
  stringHint,
  type EarOptions,
  type EarSolo,
  type Message,
} from './earGameState';
import { chordNames } from './rockerChords';
import { t } from './i18n';
import { learnedIn, LEARNED_AT, nextPace, startPace, type Pace, type Progress } from './earProgress';
import type { HeardNote } from './noteListener';
import {
  cutsAt,
  placeOf,
  splitSolo,
  WIDE_SHARE,
  windowAt,
  windowOf,
  type EarNote,
  type Place,
  type Step,
  namesOf,
  slidesOf,
  struckNames,
  voicesOf,
} from './soloEar';
import { pentatonicRoot, type Spot } from './soloPosition';

/** Where a wrong note leads back to; `none`: he only stumbles, and goes on. */
export type Back = 'none' | 'one' | 'piece' | 'solo';
export type RockerOptions = Pick<
  EarOptions,
  | 'autoListen'
  | 'reveal'
  | 'help'
  | 'length'
  | 'level'
  | 'answer'
  | 'accuracy'
  | 'guitar'
  | 'delay'
  | 'backing'
  | 'strings'
  | 'mode'
  | 'tempo'
  | 'listen'
> & {
  back: Back;
  /** The world around him; `change`: another one for every piece. */
  land: 'change' | 'canyon' | 'lava' | 'night';
  /** The next note stands on a board over him. */
  board: boolean;
  /** In time the camera is near when the tempo is slow, and further away the faster it is. */
  follow: boolean;
};
/** What lies between two platforms: a bend jumps over a monster, legato and wide leaps through a ring. */
export type Gap = 'monster' | 'ring' | null;
export type Phase = 'idle' | 'demo' | 'turn' | 'hover' | 'fall' | 'clear' | 'done';
/** What the picture has to act out; platform 0 is the start, platform i + 1 belongs to note i. */
export type Move =
  | { kind: 'jump'; to: number; seconds: number }
  | { kind: 'fall'; path: number[]; first: number; step: number; monster: number | null }
  | { kind: 'stumble'; monster: number | null }
  | { kind: 'home' }
  | { kind: 'clear' }
  | { kind: 'stage' };

const mod12 = (value: number) => ((value % 12) + 12) % 12;
/** At least this many semitones apart, a leap goes through a ring. */
const WIDE = 5;
const LEAD = 0.4;
/** Notes lie this close to the beat (eighth notes). */
const LOOSE = 0.12;
/** A guitar note is known only this long after its stroke (s). */
const LISTEN = 0.25;
/** So many missed notes one that is played right may leave behind it. */
const MOST_SKIPPED = 4;
/** So long a bend may take when there is no beat (s). */
const BEND_TIME = 2.6;
/** Falling into the gap, then hopping back: seconds for the first part, for one hop, and for all. */
const DROP = 0.24;
const HOP = 0.19;
const HOPS = 1.6;
/** Pixels to pull for the whole bend when tapping. */
const PULL = 46;
/** The space bar bends by itself in this time (s). */
const AUTO_BEND = 0.35;

export class RockerGame {
  cuts: number[] = [];
  /** Pieces played in one go, from `from` up to before `to`; null: one piece after the other. */
  span: Step | null = null;
  phase: Phase = 'idle';
  /** Notes reached so far in the whole solo: the platform the rocker stands on. */
  at = 0;
  /** Notes whose name is known by now. */
  known = new Set<number>();
  /** The next note is shown on the neck. */
  hint = false;
  /** Its string is shown: the first step of the hint. */
  near = false;
  /** Pieces played right fast enough. */
  learned = new Set<number>();
  private pace: Pace | null = null;
  /** The note the pass began with. */
  private first = 0;
  message: Message = { text: '', tone: '' };
  /** Number of the count-in. */
  count = 0;
  /** The note sounding while listening. */
  sounding = -1;
  /** How far the bend over the monster has got (semitones). */
  bent = 0;
  /** Notes that may still be missed in this piece. */
  spare = 0;
  /** Notes missed in the last pass, until they are played right. */
  missed = new Set<number>();
  /** How many there were in this pass. */
  private lost = 0;
  /** Counts the bends begun: a later one is not ended by the time of an earlier one. */
  private tries = 0;
  /** Counts the searches for a note: only the newest one is told. */
  private searches = 0;

  private readonly root: number;
  private clock: { at: number; from: number; speed: number } | null = null;
  /** What sounds right now, by the clock of `clock`: a replay or the pass. */
  private tape: { at: number; from: number; speed: number } | null = null;
  /** How long a sound takes to be heard (ms), without the wavering of what the device tells. */
  private late: number | null = null;
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private turn = 0;
  private deaf = 0;
  /** The note before was bent or slid: its pitch may still move. */
  private moved = false;
  private held: { string: Held | null; y: number; bends: boolean } | null = null;
  private places = new Map<string, Place>();
  /** Falls since the piece was last played by the game. */
  private falls = 0;
  /** When something was last played by the learner (ms). */
  private played = -Infinity;
  private asked = 0;
  private paused = false;

  constructor(
    readonly solo: EarSolo,
    public options: RockerOptions,
    private readonly sound: EarSound,
    private readonly onChange: () => void,
    private readonly onMove: (move: Move) => void = () => {},
    piece = 0,
    private readonly onPiece: (piece: number) => void = () => {},
    private readonly band: Band | null = null,
    private readonly progress: Progress | null = null,
  ) {
    sound.setTone(options.guitar);
    this.root = solo.key
      ? pentatonicRoot(
          solo.key,
          solo.notes
            .filter((note) => !note.dead)
            .map(({ midi, time, duration }) => ({ midi, time, duration, velocity: 1, track: 0 })),
        )
      : 0;
    this.split();
    this.enter(piece < this.pieces ? piece : 0);
    this.begin();
  }

  // ---- The solo and its pieces

  private split() {
    const { notes, grid, cuts } = this.solo;
    this.span = null;
    this.cuts = cuts ? cutsAt(notes, cuts) : splitSolo(notes, this.options.length, grid);
    this.learned = new Set(this.progress?.load(this.cuts));
  }
  get notes() {
    return this.solo.notes;
  }
  get pieces() {
    return this.cuts.length;
  }
  /** What is played in one go around a note: first note, and the one after the last. */
  private stretch(note = this.at): { begin: number; end: number } {
    const piece = this.pieceOf(note),
      { from, to } = this.span ?? { from: piece, to: piece + 1 };
    return { begin: this.edge(from), end: this.edge(to) };
  }
  get whole() {
    return !!this.span && this.span.to - this.span.from === this.pieces;
  }
  /** What is practised, as its first piece and the one after the last. */
  private get step(): Step {
    return this.span ?? { from: this.piece, to: this.piece + 1 };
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
    const { pace, change } = nextPace(this.pacing, clean, !this.span);
    this.pace = pace;
    return change;
  }
  /** Keeps which pieces were played right, also where the pass as a whole was not. */
  private learn() {
    if (this.tempo < LEARNED_AT) return;
    const right = learnedIn(
      this.step,
      (piece) => this.edge(piece),
      (note) => this.missed.has(note),
      0,
      this.options.accuracy,
    ).filter((piece) => !this.learned.has(piece));
    if (!right.length) return;
    for (const piece of right) this.learned.add(piece);
    this.progress?.save(this.cuts, [...this.learned]);
  }
  /** Index of the first note of a piece. */
  edge(piece: number) {
    return this.cuts[piece] ?? this.notes.length;
  }
  pieceOf(note: number) {
    let piece = 0;
    while (piece + 1 < this.pieces && this.cuts[piece + 1] <= note) piece++;
    return piece;
  }
  /** The piece being played; `at` counts on at its end, so a cleared one is still the current one. */
  get piece() {
    return this.pieceOf(this.phase === 'clear' || this.phase === 'done' ? this.at - 1 : this.at);
  }
  get place(): Place {
    const { piece } = this,
      key = `${piece}|${this.options.level}`;
    let place = this.places.get(key);
    if (!place) {
      const { strings, key: songKey } = this.solo;
      place = placeOf(
        this.notes.slice(this.edge(piece), this.edge(piece + 1)),
        strings,
        songKey,
        this.root,
        this.options.level,
      );
      this.places.set(key, place);
    }
    return place;
  }
  /** The notes of the piece he is in. */
  get own() {
    return this.notes.slice(this.edge(this.piece), this.edge(this.piece + 1));
  }
  isRoot(spot: Spot) {
    return this.solo.key !== null && mod12(this.pitch(spot)) === mod12(this.root);
  }
  pitch(spot: Spot) {
    return this.solo.strings[spot.string] + spot.fret;
  }
  /** What the rocker meets on the way to a note. */
  gapBefore(note: number): Gap {
    const own = this.notes[note],
      before = this.notes[note - 1];
    if (own?.bend) return 'monster';
    if (!own || !before || own.dead || before.dead) return null;
    const slide = slidesOf(before).at(-1);
    // He slides right up to where the next one begins.
    if (slide && slide.at > 0.99 && before.midi + slide.by === own.midi) return null;
    return before.tied || Math.abs(own.midi - before.midi - (slide?.by ?? 0)) >= WIDE ? 'ring' : null;
  }
  /** The next note, once all is ready for it. */
  get wanted(): EarNote | undefined {
    return this.phase === 'turn' || this.phase === 'hover' ? this.notes[this.at] : undefined;
  }
  /** What stands on a note's platform; `!`: missed in the last pass. */
  labelOf(note: number): string {
    return this.nameOf(note) + (this.missed.has(note) ? '!' : '');
  }
  /** How a note is played, as tablature writes it over the lines. */
  markOf(note: number): string {
    return this.notes[note]?.palm ? 'P.M.' : '';
  }
  /** Its name, and for a chord its grip, is to be seen. */
  namedAt(note: number): boolean {
    return note >= 0 && this.nameOf(note) !== '?';
  }
  /** Unknown ones tell where to strike, if they tell at all. */
  private nameOf(note: number): string {
    const own = this.notes[note],
      chord = chordNames(own, this.solo.strings.length);
    if (this.known.has(note) || own.dead) return chord ?? namesOf(own, true);
    const told = this.hint && note === this.at && this.options.mode === 'calm' && !!this.wanted;
    return this.options.help === 'ear' && !told ? '?' : (chord ?? struckNames(own, true));
  }
  /** The next note is to be seen on the neck. */
  get shown() {
    // Where a dead note is struck cannot be found by ear.
    return !!this.wanted && (this.hint || this.options.help === 'place' || !!this.wanted.dead);
  }
  /** The string of the next note, once it may be seen. */
  get shownString(): number | null {
    return this.wanted && this.options.mode === 'calm' && (this.shown || this.near || this.options.strings)
      ? this.wanted.string
      : null;
  }
  /** Semitones a bend has to reach. Loose: one that nearly gets there will do. */
  reachOf(note: EarNote) {
    const bend = note.bend ?? 0;
    return this.options.accuracy === 'loose' && this.options.answer === 'guitar' && bend >= 2
      ? bend - 1.25
      : bend - 0.4;
  }
  get speed() {
    if (this.options.mode === 'beat') return this.tempo / 100;
    return this.phase === 'demo' ? this.options.listen / 100 : 1;
  }
  /** The clock of the pass runs (the rocker walks by himself). */
  get running() {
    return this.clock !== null;
  }
  get playing() {
    return this.phase === 'demo' || this.running;
  }
  private get lag() {
    return this.options.delay[this.options.answer] + this.sound.latency() * 1000;
  }
  timeAt(now: number): number | null {
    return this.clock && this.clock.from + ((now - this.clock.at) / 1000) * this.clock.speed;
  }
  /** The score time heard at `now`: the picture runs by it. Null while nothing sounds. */
  playhead(now: number): number | null {
    if (!this.tape) return null;
    const late = this.sound.latency() * 1000;
    this.late = this.late === null ? late : this.late + (late - this.late) * 0.05;
    const { at, from, speed } = this.tape;
    return from + ((now - this.late - at) / 1000) * speed;
  }
  /** The first beat of the count-in before the next note: its eighth notes. */
  private get countFrom() {
    const { grid } = this.solo;
    return Math.ceil((this.notes[this.at].at - grid.bar - LOOSE) / grid.beat);
  }
  /** Score time at which the count-in begins. */
  get runUp() {
    const { grid } = this.solo;
    return grid.toTime(this.countFrom * grid.beat);
  }
  /** Seconds as heard until the next note is due; null without a beat. */
  due(now: number): number | null {
    const time = this.timeAt(now),
      next = this.notes[this.at];
    return time === null || !next ? null : (next.time - time) / this.clock!.speed;
  }

  // ---- Changes from outside

  setOptions(options: RockerOptions) {
    const before = this.options;
    this.options = options;
    if (options.tempo !== before.tempo) this.pace = null;
    this.sound.setTone(options.guitar);
    if (options.length !== before.length && !this.solo.cuts) {
      const note = this.at;
      this.split();
      this.places.clear();
      this.enter(this.pieceOf(Math.min(note, this.notes.length - 1)));
      this.onMove({ kind: 'home' });
    } else if (
      options.mode !== before.mode ||
      (options.mode === 'beat' && options.tempo !== before.tempo) ||
      options.answer !== before.answer
    ) {
      this.enter(this.span?.from ?? this.piece);
      this.onMove({ kind: 'home' });
      if (options.mode !== before.mode) this.begin();
    } else if (options.listen !== before.listen && options.mode === 'calm' && this.phase === 'demo')
      this.listen();
    this.onChange();
  }
  /** Meanwhile (the settings are open) nothing begins by itself. */
  pause(paused: boolean) {
    this.paused = paused;
  }
  /** Something new: it is played once. */
  private begin() {
    if (this.options.autoListen) this.listenSoon(0.9);
  }
  /** Plays the piece after some seconds, but not into what the learner is playing. */
  private listenSoon(seconds: number) {
    const asked = ++this.asked,
      { at } = this;
    const look = () => {
      // Already on the way: nothing has to be heard.
      if (asked !== this.asked || this.at !== at || (this.phase !== 'turn' && this.phase !== 'idle')) return;
      if (this.paused || performance.now() - this.played < STILL) this.later(look, 0.2);
      else this.listen(at);
    };
    this.later(look, seconds);
  }
  /** At one's own pace: tells the next note once it was searched for long enough. */
  private revealLater() {
    const { at, turn } = this,
      { reveal, mode } = this.options;
    if (!reveal || mode !== 'calm' || this.hint) return;
    const search = ++this.searches;
    const look = () => {
      if (search !== this.searches) return;
      if (turn !== this.turn || this.at !== at || this.phase !== 'turn') return;
      if (this.paused) return this.later(look, 0.2);
      this.hint = true;
      this.onChange();
    };
    this.later(look, reveal);
  }
  /** Stands at the start of a piece. */
  private enter(piece: number) {
    this.halt();
    this.falls = 0;
    this.missed.clear();
    this.at = this.edge(piece);
    for (let note = 0; note < this.at; note++) this.known.add(note);
    this.ready();
  }
  /** Waits for the player where the rocker stands. */
  private ready() {
    this.near = false;
    this.hint = this.at === this.stretch().begin || this.at === this.edge(this.piece);
    if (this.options.mode === 'beat') {
      this.phase = 'idle';
      this.say(t('The rocker runs by himself and lands on the beat. Play each note as he lands.'));
    } else {
      this.phase = 'turn';
      this.say(this.ask());
      this.revealLater();
    }
  }
  goTo(piece: number) {
    if (piece < 0 || piece >= this.pieces) return;
    this.span = null;
    this.onPiece(piece);
    this.enter(piece);
    this.onMove({ kind: 'home' });
    this.begin();
    this.onChange();
  }
  /** Practises pieces `from` up to before `to` in one go, as on a loop. */
  choose(from: number, to: number) {
    if (to - from <= 1) return this.goTo(from);
    this.span = { from, to };
    this.enter(from);
    this.onMove({ kind: 'home' });
    this.begin();
    this.onChange();
  }
  restart() {
    this.pace = null;
    this.known.clear();
    if (this.span) return this.choose(this.span.from, this.span.to);
    this.goTo(0);
  }
  stop() {
    this.enter(this.span?.from ?? this.piece);
    this.say(t('Paused'));
    this.onMove({ kind: 'home' });
    this.onChange();
  }
  showHint() {
    if (this.phase !== 'turn') return;
    if (!this.near && !this.options.strings) {
      this.near = true;
      this.say(stringHint(this.solo.strings, this.notes[this.at]));
      this.revealLater();
      return this.onChange();
    }
    this.hint = true;
    this.say(
      this.notes[this.at].bend
        ? t('Press this note and bend it up.')
        : t('This is where the next note lies.'),
    );
    this.onChange();
  }
  dispose() {
    this.halt();
    this.sound.close();
  }
  private say(text: string, tone: Message['tone'] = '') {
    this.message = { text, tone };
  }
  private ask() {
    const note = this.notes[this.at];
    if (note.dead) return t('A dead note: damp the string marked x and strike it.');
    if (note.bend)
      return this.options.answer === 'guitar'
        ? t('A monster! Play the note and bend it up {how}.', { how: bendSize(note.bend) })
        : t('A monster! Press the note and pull it up.');
    if (this.options.help === 'place') return t('Jump to the note that is shown.');
    return this.hint ? t('Jump! The first note is shown.') : t('Which note comes next?');
  }
  private halt() {
    this.turn++;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    this.sound.stop();
    this.band?.stop();
    this.held = null;
    this.clock = null;
    this.tape = null;
    this.late = null;
    this.count = 0;
    this.sounding = -1;
    this.bent = 0;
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
  /** Goes on once the guitar can sound, unless something else was asked for by then. */
  private waits(goOn: () => void): boolean {
    const loading = this.sound.loading();
    if (!loading) return false;
    const { turn } = this;
    void loading.then(() => turn === this.turn && goOn());
    return true;
  }

  // ---- Listening

  private strum(note: EarNote, at: number, length: number, legato = false) {
    for (const voice of voicesOf(note))
      if (note.dead) this.sound.thud(voice.midi, at, 0.55);
      else
        this.sound.pluck(
          voice.midi + (voice.harmonic ?? 0),
          at,
          length,
          note.along.length ? 0.44 : 0.55,
          glideOf(voice, length),
          legato,
          note.palm,
        );
  }
  private playChords(from: number, to: number, at: (time: number) => number, speed: number) {
    if (this.options.backing !== 'chords') return;
    const { chords } = this.solo;
    const voicing = (chord: ChordEvent) => chordTones(chord).map((tone) => 45 + mod12(chord.root - 9) + tone);
    chords.forEach((chord, i) => {
      const start = Math.max(from, chord.time),
        end = Math.min(to, chords[i + 1]?.time ?? Infinity);
      if (end - start >= 0.05) this.sound.chord(voicing(chord), at(start), (end - start) / speed);
    });
  }
  /** Plays the piece from its start; in time, the pass follows. Then it goes on at note `then`. */
  listen(then?: number) {
    const { piece, span } = this,
      { begin, end: after } = this.stretch(this.edge(piece));
    this.halt();
    this.sound.resume();
    this.at = begin;
    this.phase = 'demo';
    this.hint = this.near = false;
    const { speed } = this;
    this.say(
      span
        ? t('Pieces {from} to {to}: listen, the firefly jumps ahead.', { from: span.from + 1, to: span.to })
        : t('Piece {n}: listen, the firefly jumps ahead.', { n: piece + 1 }),
    );
    this.onMove({ kind: 'home' });
    if (this.waits(() => this.listen(then))) return this.onChange();
    const first = this.at,
      notes = this.notes.slice(first, after),
      last = notes[notes.length - 1],
      from = notes[0].time,
      end = last.time + last.duration,
      start = this.sound.now() + LEAD,
      clock = performance.now() + LEAD * 1000,
      heard = this.sound.latency();
    const wait = (time: number) => (time - from) / speed;
    this.playChords(from, end, (time) => start + wait(time), speed);
    this.tape = { at: clock, from, speed };
    notes.forEach((note, i) => {
      const before = notes[i - 1];
      const legato = !!before?.tied && before.string === note.string;
      this.strum(note, start + wait(note.time), note.duration / speed, legato);
      this.later(
        () => {
          this.sounding = first + i;
          this.onChange();
        },
        LEAD + heard + wait(note.time),
      );
    });
    this.later(
      () => {
        this.halt();
        this.deaf = performance.now() + 300;
        if (then !== undefined && then > this.at) {
          this.at = then;
          this.onMove({ kind: 'jump', to: then, seconds: 0.34 });
        }
        if (this.options.mode === 'beat') return this.play();
        this.ready();
        this.onChange();
      },
      LEAD + heard + 0.1 + wait(end),
    );
    this.onChange();
  }

  // ---- Jumping

  /** `hit` false: the note was missed, and he runs on all the same. */
  private land(text?: string, hit = true) {
    const note = this.at,
      next = this.notes[note + 1],
      piece = this.pieceOf(note);
    if (!this.running && this.options.back === 'none') this.falls = 0;
    if (hit) {
      this.known.add(note);
      this.missed.delete(note);
    } else {
      this.missed.add(note);
      this.lost++;
    }
    this.at++;
    this.hint = this.near = false;
    this.bent = 0;
    this.moved = !!this.notes[note].glide;
    this.phase = 'turn';
    const last = this.at === this.stretch(note).end;
    const gap = next && !last ? (next.time - this.notes[note].time) / this.speed : 1;
    const seconds = this.running ? Math.max(0.1, Math.min(0.34, gap * 0.6)) : 0.34;
    if (hit) this.onMove({ kind: 'jump', to: this.at, seconds });
    else this.onMove({ kind: 'stumble', monster: this.notes[note].bend ? note : null });
    if (last) {
      this.phase = 'clear';
      // In time the last note is played to its end.
      const { time, duration } = this.notes[note],
        now = this.timeAt(performance.now()),
        rest = now === null ? 0 : (time + duration - now) / this.speed;
      this.later(() => this.cleared(piece), Math.max(seconds, Math.min(rest, 2)));
    } else {
      if (text) this.say(text, hit ? 'good' : 'bad');
      else if (!this.running) this.say(this.ask());
      if (this.running) this.watchClock();
      else this.revealLater();
    }
    this.onChange();
  }
  private cleared(piece: number) {
    const { begin } = this.stretch(this.at - 1),
      // One who tumbled back a little has not played all of it in one go.
      pass = this.running && this.first === begin,
      clean = this.lost <= this.spare;
    if (pass) this.learn();
    const change = pass ? this.paced(clean) : null;
    if (this.running && !clean) return this.again(change === 'slower');
    const faster = change === 'faster';
    this.halt();
    this.falls = 0;
    const { span } = this;
    if (faster || (span && !this.whole)) {
      // Around again, until something else is chosen.
      const text = faster
        ? t('Clean, now {n} %', { n: this.tempo })
        : t('Pieces {from} to {to} done! Once more.', { from: span!.from + 1, to: span!.to });
      this.say(text, 'good');
      this.onMove({ kind: 'clear' });
      this.later(() => {
        this.enter(this.pieceOf(begin));
        if (faster) this.say(text, 'good');
        this.onMove({ kind: 'home' });
        if (this.options.mode === 'beat') this.later(() => this.play(), 0.5);
        this.onChange();
      }, 1.5);
    } else if (this.at === this.notes.length) {
      this.phase = 'done';
      if (!span) this.onPiece(0);
      this.say(
        this.solo.what === 'song'
          ? t('You are on stage! You played the whole song.')
          : this.solo.what
            ? t('You are on stage! You played the whole loop.')
            : t('You are on stage! You played the whole solo.'),
        'good',
      );
      this.onMove({ kind: 'stage' });
    } else {
      this.onPiece(piece + 1);
      this.say(t('Piece {n} done!', { n: piece + 1 }), 'good');
      this.onMove({ kind: 'clear' });
      this.later(() => {
        this.phase = 'turn';
        this.listen();
      }, 1.5);
    }
    this.onChange();
  }
  /** The pass is over, but notes were missing: which ones, and once more. */
  private again(slower = false) {
    const { begin, end } = this.stretch(this.at - 1),
      missed = [...this.missed].sort((a, b) => a - b),
      what =
        missed.length > 6
          ? `${t('{n} of {count} notes missed', { n: missed.length, count: end - begin })}.`
          : t('Missing: note {list}. Once more.', { list: missed.map((i) => i - begin + 1).join(', ') }),
      text = slower ? `${what} ${t('A little slower, now {n} %', { n: this.tempo })}` : what;
    const falls = this.falls + 1,
      { autoListen } = this.options,
      listens = autoListen > 0 && falls >= autoListen;
    this.halt();
    this.say(text, 'bad');
    this.later(() => {
      this.enter(this.pieceOf(begin));
      this.missed = new Set(missed);
      this.falls = listens ? 0 : falls;
      this.say(text, 'bad');
      this.onMove({ kind: 'home' });
      if (listens) this.listenSoon(0.1);
      else this.play(text);
      this.onChange();
    }, 1.8);
    this.onChange();
  }
  /** Something went wrong, and he stays where he is or runs on. */
  private stumble(text: string) {
    if (this.running) return this.land(text, false);
    const { at } = this,
      monster = this.phase === 'hover' ? at : null,
      { autoListen } = this.options;
    this.held?.string?.end();
    this.held = null;
    this.bent = 0;
    this.phase = 'turn';
    this.deaf = performance.now() + 150;
    this.say(text, 'bad');
    this.onMove({ kind: 'stumble', monster });
    if (autoListen > 0 && ++this.falls >= autoListen) {
      this.falls = 0;
      this.listenSoon(0.6);
    } else if (monster !== null) this.revealLater();
    this.onChange();
  }
  private fail(text: string) {
    if (this.options.back === 'none') return this.stumble(text);
    if (this.running && this.paced(false) === 'slower')
      text += ` ${t('A little slower, now {n} %', { n: this.tempo })}`;
    const from = this.at,
      { begin } = this.stretch(from),
      { back, mode } = this.options;
    const goal = back === 'one' ? Math.max(begin, from - 1) : back === 'solo' && !this.span ? 0 : begin;
    const monster = this.phase === 'hover' ? from : null;
    const { autoListen } = this.options;
    const again = autoListen > 0 && ++this.falls >= autoListen;
    if (again) this.falls = 0;
    this.halt();
    this.phase = 'fall';
    this.say(text, 'bad');
    const path: number[] = [];
    for (let platform = from; platform >= goal; platform--) path.push(platform);
    const step = Math.min(HOP, HOPS / path.length);
    this.onMove({ kind: 'fall', path, first: DROP, step, monster });
    this.later(
      () => {
        this.at = goal;
        this.deaf = performance.now() + 150;
        // The reason stays to be read until the next note.
        if (mode === 'beat') {
          this.phase = 'idle';
          if (!again) this.later(() => this.play(text), 0.5);
        } else {
          this.ready();
          this.say(text, 'bad');
        }
        if (again) this.listenSoon(0.6);
        this.onChange();
      },
      DROP + step * path.length,
    );
    this.onChange();
  }
  /** Something right was played: over the gap, or up in the air until the bend arrives. */
  private leap(text?: string, whole = false) {
    const note = this.notes[this.at];
    if (!note.bend || whole) return this.land(note.bend ? t('Right over it!') : text);
    this.phase = 'hover';
    this.bent = 0;
    this.tries++;
    this.say(t('Bend it up!'));
    this.waitForBend();
    this.onChange();
  }
  private waitForBend() {
    const { at, turn, tries } = this,
      note = this.notes[at],
      due = this.due(performance.now());
    const { answer } = this.options;
    if (due === null && answer === 'tap') return;
    const time =
      due === null
        ? BEND_TIME
        : due +
          Math.max(note.duration / this.speed, 0.45) +
          (answer === 'guitar' ? LISTEN : 0) +
          this.lag / 1000;
    this.later(() => {
      if (turn === this.turn && this.phase === 'hover' && this.at === at && this.tries === tries)
        this.bendOver();
    }, time);
  }
  /** The bend ended too low. */
  private bendOver() {
    if (this.running && this.spare > 0 && this.options.back !== 'none') {
      this.spare--;
      return this.land(t('That was close!'));
    }
    this.fail(t('Not bent up far enough, the monster got you!'));
  }
  private bendTo(semitones: number) {
    if (this.phase !== 'hover') return;
    const note = this.notes[this.at];
    this.bent = Math.max(0, Math.min(note.bend! + 1, semitones));
    if (this.bent >= this.reachOf(note)) this.leap(undefined, true);
  }

  // ---- In time

  /** Count-in, then the rocker walks; `text` says what went wrong before. */
  play(text?: string) {
    const first = this.notes[this.at];
    if (!first) return this.restart();
    this.halt();
    this.sound.resume();
    if (this.waits(() => this.play(text))) return;
    const { grid } = this.solo,
      { speed } = this,
      { end: after } = this.stretch(),
      last = this.notes[after - 1],
      end = last.time + last.duration,
      lead = 0.25,
      heard = this.sound.latency();
    this.phase = 'turn';
    this.lost = 0;
    this.first = this.at;
    this.hint = true;
    const { accuracy, answer } = this.options;
    this.spare = accuracy === 'loose' ? Math.floor((after - this.at) / 4) : 0;
    if (text) this.say(text, 'bad');
    else
      this.say(
        answer === 'guitar'
          ? t('Play along after the count-in.')
          : t('Tap in time after the count-in, or press the space bar.'),
      );
    const beatFrom = this.countFrom,
      from = this.runUp,
      start = this.sound.now() + lead;
    const wait = (time: number) => (time - from) / speed;
    this.clock = this.tape = { at: performance.now() + lead * 1000, from, speed };
    // The recording plays from the count-in on; then its drums keep the time, not the clicks.
    const band =
      this.options.backing === 'song' && !!this.band?.start((now) => this.playhead(now), from, end, speed);
    for (let beat = beatFrom, n = 1; ; beat++) {
      const units = beat * grid.beat,
        time = grid.toTime(units);
      if (time >= end - 0.02) break;
      const before = units < first.at - LOOSE;
      if (band && !before) break;
      const inBar = ((units % grid.bar) + grid.bar) % grid.bar;
      this.sound.click(start + wait(time), before ? n === 1 : inBar < 0.01);
      if (!before) continue;
      const number = n++;
      this.later(
        () => {
          this.count = number;
          this.onChange();
        },
        lead + heard + wait(time),
      );
    }
    this.later(
      () => {
        this.count = 0;
        this.onChange();
      },
      lead + heard + wait(grid.toTime(first.at - 0.5)),
    );
    this.playChords(first.time, end, (time) => start + wait(time), speed);
    this.watchClock();
    this.onChange();
  }
  /** Without a stroke for the next note in time, the rocker falls. */
  private watchClock() {
    const { at } = this;
    this.later(() => this.tooLate(at), Math.max(0.05, this.due(performance.now())! + this.tolerance));
  }
  /** How long after a note a stroke for it may still arrive (s). */
  private get tolerance() {
    const { answer, accuracy, delay } = this.options;
    return (
      windowAt(accuracy, this.speed) +
      0.02 +
      this.sound.latency() +
      Math.max(0, delay[answer]) / 1000 +
      (answer === 'guitar' ? LISTEN : 0)
    );
  }
  private tooLate(note: number) {
    if (!this.running || this.phase !== 'turn' || this.at !== note) return;
    if (this.spare > 0 && this.options.back !== 'none') {
      this.spare--;
      return this.land(t('That was close!'));
    }
    this.fail(this.options.back === 'none' ? t('Missed! Keep going.') : t('Jumped too late! Once more.'));
  }
  /** Whether something played at `now` may be meant for a note: a tap (only its moment counts), or the guitar. */
  private meant(now: number, note?: HeardNote): (i: number) => boolean {
    const time = this.timeAt(now - this.lag),
      { accuracy, answer } = this.options,
      { speed } = this,
      { begin, end } = this.stretch(),
      piece = this.notes.slice(begin, end);
    const share = answer === 'guitar' && accuracy === 'loose' ? WIDE_SHARE : undefined;
    return (i) =>
      time !== null &&
      i < end &&
      (!note ||
        fitsNote(this.notes[i], note, accuracy) ||
        // Loose: a dead note that still sounds a little will do.
        (!!this.notes[i].dead && !note.legato && accuracy === 'loose')) &&
      Math.abs(this.notes[i].time - time) / speed <=
        windowOf(piece, i - begin, speed, windowAt(accuracy, speed), share);
  }
  /**
   * A later note was played: those before it were missed, which may happen. In fast runs several are
   * due before the first one counts as missed, and one mistake must not take the next notes with it.
   */
  private catchUp(now: number, note?: HeardNote) {
    if (!this.running || this.phase !== 'turn') return;
    const fits = this.meant(now, note);
    let goal = this.at;
    while (goal < this.at + MOST_SKIPPED && !fits(goal)) goal++;
    if (!fits(goal) || (this.options.back !== 'none' && this.spare < goal - this.at)) return;
    while (this.at < goal && this.phase === 'turn') {
      if (this.options.back === 'none') this.stumble(t('Missed! Keep going.'));
      else {
        this.spare--;
        this.land(t('That was close!'));
      }
    }
  }
  private strike(now: number, note?: HeardNote): boolean {
    this.catchUp(now, note);
    if (this.phase !== 'turn' || !this.meant(now, note)(this.at)) return false;
    const { bend = 0, midi } = this.notes[this.at];
    const up = note ? mod12(asFretted(this.notes[this.at], note).midi - midi + 1) - 1 : 0;
    this.leap(undefined, !!note && bend > 0 && up >= this.reachOf(this.notes[this.at]));
    return true;
  }

  // ---- Tapping: press a note, pull up or down to bend it

  /**
   * A spot on the neck, or anywhere (`spot` null) when only the moment counts. `auto`: pressed with
   * a key, which cannot be pulled, so it bends by itself.
   */
  press(spot: Spot | null, y = 0, auto = false) {
    if (this.options.answer !== 'tap') return;
    this.played = performance.now();
    this.release();
    if (this.phase !== 'turn' && this.phase !== 'idle' && this.phase !== 'done') return;
    this.sound.resume();
    this.catchUp(performance.now());
    const note = this.phase === 'turn' ? this.notes[this.at] : undefined;
    const midi = this.running && note ? note.midi : spot && this.pitch(spot);
    if (midi === null) return;
    if (note?.bend && (this.running || voicesOf(note).some((voice) => voice.midi === midi))) {
      const string = this.sound.hold(midi, 0.6);
      const bends = this.running ? this.strike(performance.now()) : true;
      if (!this.running) this.leap();
      this.held = { string, y, bends };
      if (auto && bends) this.bendAlone(0);
      return;
    }
    if (this.running) {
      if (this.strike(performance.now())) this.strum(note!, this.sound.now(), note!.duration / this.speed);
      else this.sound.click(this.sound.now(), false, true);
      return;
    }
    // Only the string matters: where it is damped makes no difference.
    if (note?.dead) {
      if (!voicesOf(note).some((voice) => voice.string === spot!.string)) {
        this.sound.thud(midi, this.sound.now(), 0.55);
        this.say(this.ask());
        return this.onChange();
      }
      this.strum(note, this.sound.now(), 0.1);
      return this.leap();
    }
    if (note && voicesOf(note).some((voice) => voice.midi === midi))
      this.strum(note, this.sound.now(), Math.max(0.6, note.duration));
    else this.sound.pluck(midi, this.sound.now(), 0.9, 0.55);
    if (note) this.judge(midi);
  }
  private bendAlone(part: number) {
    const { held } = this;
    if (!held?.bends || this.phase !== 'hover') return;
    this.pulled(part * this.notes[this.at].bend!);
    if (this.phase === 'hover') this.later(() => this.bendAlone(part + 0.1), AUTO_BEND / 10);
  }
  pull(y: number) {
    if (!this.held?.bends || this.phase !== 'hover') return;
    this.pulled((Math.abs(y - this.held.y) / PULL) * this.notes[this.at].bend!);
    this.onChange();
  }
  private pulled(semitones: number) {
    this.held?.string?.bend(semitones);
    this.bendTo(semitones);
  }
  release() {
    const { held } = this;
    this.held = null;
    held?.string?.end();
    if (held?.bends && this.phase === 'hover') this.bendOver();
  }
  /** At one's own pace: the pitch decides. */
  private judge(midi: number) {
    const { midi: wanted } = this.notes[this.at];
    const guitar = this.options.answer === 'guitar';
    const tapped = !guitar && this.notes[this.at].along.some((voice) => voice.midi === midi);
    if (midi === wanted || tapped || (guitar && mod12(midi - wanted) === 0)) this.leap();
    else
      this.fail(
        midi < wanted ? t('Wrong! The wanted note is higher.') : t('Wrong! The wanted note is lower.'),
      );
  }

  // ---- The guitar

  /** The guitar's pitch all the time: it lifts the rocker over the monster. */
  watch(midi: number | null) {
    if (this.options.answer !== 'guitar' || midi === null) return;
    this.played = performance.now();
    if (this.phase !== 'hover') return;
    midi = asFretted(this.notes[this.at], { midi, time: 0, legato: true }).midi;
    const up = midi - this.notes[this.at].midi;
    // In any octave; a little too low is still the start of the bend.
    const bent = ((((up + 1) % 12) + 12) % 12) - 1;
    const most = this.notes[this.at].bend! + 1.5;
    if (bent > most) return;
    const before = this.bent;
    this.bendTo(bent);
    if (Math.abs(before - this.bent) > 0.05) this.onChange();
  }
  /** Strings struck together that the guitar may play now, the likeliest first. */
  chordsNow(): Chord[] {
    return this.notes
      .slice(this.at, this.at + (this.running ? 2 : 1))
      .filter((note) => note.along.length && !note.dead)
      .map(voicesOf);
  }
  /** A damped string may be played now. */
  deadNow(): boolean {
    return this.notes.slice(this.at, this.at + (this.running ? 2 : 1)).some((note) => note.dead);
  }
  hear(note: HeardNote) {
    if (this.options.answer !== 'guitar' || performance.now() < this.deaf) return;
    // The next note is already there: the bend before it is over.
    const next = this.notes[this.at + 1];
    if (
      this.phase === 'hover' &&
      this.running &&
      !note.legato &&
      next &&
      fitsNote(next, note, this.options.accuracy)
    ) {
      const due = (next.time - this.timeAt(note.time - this.lag)!) / this.speed;
      if (due < 0.12) this.bendOver();
    }
    if (this.phase !== 'turn') return;
    if (this.running) return void this.strike(note.time, note);
    if (!note.legato) this.moved = false;
    // Letting a bend down again is no new note.
    else if (this.moved) return;
    const wanted = this.notes[this.at];
    if (note.dead || wanted.dead) {
      if (note.dead && wanted.dead) this.leap();
      else if (!note.dead && !note.legato) {
        this.say(this.ask());
        this.onChange();
      }
      return;
    }
    note = asFretted(wanted, note);
    if (wanted.along.length && !note.chord) {
      if (note.legato) return;
      // Only one of two strings: right, but not all of it.
      if (voicesOf(wanted).some((voice) => mod12(voice.midi - note.midi) === 0)) {
        this.say(
          wanted.along.length > 1
            ? t('Right, but this is a chord. Play all of its strings.')
            : t('Right, but two strings sound together here. Play both.'),
        );
        return this.onChange();
      }
    }
    if (wanted.bend) {
      const up = mod12(note.midi - wanted.midi);
      if (up <= wanted.bend && up >= this.reachOf(wanted)) return this.leap(undefined, true);
      if (up < wanted.bend && !note.legato) return this.leap();
    }
    // Sliding or bending up to a note passes others on the way.
    if (note.legato && note.midi !== wanted.midi) return;
    this.judge(note.midi);
  }
}
