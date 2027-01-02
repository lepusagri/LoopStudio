import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordingFor, strokeOf, type EarSound } from './earAudio';
import {
  delayOf,
  EarGameState,
  FALL,
  fromStandard,
  MEASURE_CLICKS,
  shifted,
  type EarOptions,
  type EarSolo,
} from './earGameState';
import { pictureOf } from './earPicture';
import { newTake } from './earTake';
import { tuning } from './music';
import { scoreGrid, type EarNote } from './soloEar';

const grid = scoreGrid(
  [0, 2, 4, 6].map((time, i) => ({ time, bar: i + 1 })),
  { numerator: 4, denominator: 4 },
  120,
);
/** Two pieces of four notes: quarters in bars 1 and 3. */
const spots = [
  [2, 7],
  [1, 5],
  [1, 8],
  [0, 5],
  [0, 8],
  [0, 5],
  [1, 8],
  [2, 5],
];
const notes: EarNote[] = spots.map(([string, fret], i) => {
  const time = (i < 4 ? i : i + 4) * 0.5;
  return {
    midi: tuning[string] + fret,
    string,
    fret,
    time,
    duration: 0.45,
    at: grid.toUnits(time),
    length: 1.8,
    tied: false,
    along: [],
  };
});
const solo: EarSolo = {
  notes,
  grid,
  chords: [{ time: 0, root: 9, suffix: 'm' }],
  strings: tuning,
  key: { root: 9, minor: true },
  cuts: [0, 4],
};
const options: EarOptions = {
  length: 'medium',
  level: 'medium',
  answer: 'tap',
  strings: false,
  help: 'ear',
  accuracy: 'normal',
  guitar: 'crunch',
  backing: 'song',
  autoListen: 0,
  reveal: 0,
  board: true,
  mode: 'calm',
  tempo: 60,
  listen: 100,
  delay: { tap: 0, guitar: 0 },
};
function start(change: Partial<EarOptions> = {}, piece = 0) {
  const plucked: number[] = [];
  const sound: EarSound = {
    resume() {},
    setTone() {},
    hold: () => null,
    thud() {},
    loading: () => null,
    now: () => performance.now() / 1000,
    latency: () => 0,
    pluck: (midi) => plucked.push(midi),
    chord() {},
    click() {},
    stop() {},
    close() {},
  };
  const saved: number[] = [];
  const game = new EarGameState(
    { ...solo },
    { ...options, ...change },
    sound,
    () => {},
    piece,
    (at) => saved.push(at),
  );
  return { game, plucked, saved };
}
const inTime = (game: EarGameState) => game.setOptions({ ...game.options, mode: 'beat' });
/** One pass from play() on: `strikes` are note numbers, late by `late` seconds as heard. */
function playPass(game: EarGameState, strikes: number[], late = 0, midi?: (i: number) => number) {
  const speed = game.tempo / 100,
    lead = 250,
    from = game.notes[0].time - 2;
  const begin = performance.now();
  for (const i of strikes) {
    const at = begin + lead + ((game.notes[i].time - from) / speed + late) * 1000;
    vi.advanceTimersByTime(at - performance.now());
    if (midi) game.hear({ midi: midi(i), time: performance.now(), legato: false });
    else game.strike();
  }
  while (game.pass) vi.advanceTimersByTime(20);
}
const all = [0, 1, 2, 3];

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

describe('the picture of the flight', () => {
  it('flies along while several pieces are played to the learner', () => {
    const { game } = start({ mode: 'beat' });
    game.choose(0, 2);
    expect(game.phase).toBe('time');
    expect(pictureOf(game, null).now).toBeNull();
    game.listen();
    vi.advanceTimersByTime(1000);
    const first = pictureOf(game, null);
    expect(first.listening).toBe(true);
    vi.advanceTimersByTime(1000);
    const gone = pictureOf(game, null).now! - first.now!;
    expect(gone).toBeCloseTo(game.tempo / 100, 2);
    // An earlier pass being looked at does not stop it.
    game.stop();
    const take = newTake(game.notes, 1);
    expect(pictureOf(game, take)).toMatchObject({ take, now: null });
    game.listen();
    expect(pictureOf(game, take).now).not.toBeNull();
    game.stop();
    expect(pictureOf(game, take)).toMatchObject({ take, now: null });
    // Between two passes the last one stays to be seen.
    game.play();
    playPass(game, [0, 1]);
    expect(game.playing).toBe(true);
    expect(pictureOf(game, game.takes[0])).toMatchObject({ take: game.takes[0], now: null });
  });
});

describe('finding the notes', () => {
  it('says higher or lower and goes on to the next piece', () => {
    const { game, saved } = start({ autoListen: 3 });
    game.stop();
    game.pick({ string: 1, fret: 5 });
    expect(game.message).toEqual({ text: 'The note is lower.', tone: 'bad' });
    game.pick({ string: 4, fret: 6 });
    expect(game.message.text).toBe('The note is higher.');
    game.pick({ string: 2, fret: 7 });
    expect([game.found, game.message.text]).toEqual([1, 'Right']);
    // The same pitch on another string is right as well.
    game.pick({ string: 2, fret: 9 });
    game.pick({ string: 0, fret: 3 });
    game.pick({ string: 0, fret: 5 });
    expect([game.phase, game.found, game.message.text]).toEqual(['clear', 4, 'Piece 1 done!']);
    vi.advanceTimersByTime(1600);
    expect([game.phase, game.index, game.found, game.playing]).toEqual(['find', 1, 0, true]);
    expect(saved).toEqual([0, 4]);
    vi.advanceTimersByTime(10_000);
    expect(game.playing).toBe(false);
  });
  it('ends with the last piece and begins again; several are searched in one go', () => {
    const { game, saved } = start({}, 1);
    for (const note of notes.slice(4)) game.pick(note);
    expect([game.phase, game.message.text]).toEqual(['done', 'You are through! You played the whole solo.']);
    game.restart();
    expect([game.phase, game.index]).toEqual(['find', 0]);
    expect(saved).toEqual([4, 0, 0]);
    game.choose(0, 2);
    expect([game.phase, game.whole]).toEqual(['find', true]);
    for (const note of notes.slice(0, 5)) game.pick(note);
    expect([game.found, game.piece]).toEqual([5, 1]);
    // Starting over works from the piece one is in.
    game.pick(notes[4]);
    expect(game.message.tone).toBe('');
  });
  it('does not hang when it is stopped between two pieces', () => {
    const { game } = start();
    for (const note of notes.slice(0, 4)) game.pick(note);
    game.stop();
    expect([game.phase, game.index]).toEqual(['find', 1]);
  });
  it('shows the next note until it is found, its string always if wanted', () => {
    const { game } = start();
    expect(game.shownString).toBeNull();
    // First the string, then the fret.
    game.showHint();
    expect([game.shownString, game.shown, game.message.text]).toEqual([2, false, 'Look on string 3 (G).']);
    game.showHint();
    expect([game.shownString, game.shown]).toEqual([2, true]);
    game.pick({ string: 2, fret: 5 });
    expect(game.shown).toBe(true);
    game.pick({ string: 2, fret: 7 });
    expect([game.shownString, game.shown]).toEqual([null, false]);
    game.setOptions({ ...options, strings: true });
    expect([game.shownString, game.shown]).toEqual([1, false]);
  });
  it('shows the first note when easy, but has it played', () => {
    const { game } = start({ level: 'easy' });
    expect([game.found, game.shown]).toEqual([0, true]);
    game.pick({ string: 2, fret: 7 });
    expect([game.found, game.shown]).toEqual([1, false]);
  });
  it('lets one start over from the first note', () => {
    const { game } = start({ answer: 'guitar' });
    vi.advanceTimersByTime(1000);
    const hear = (midi: number, legato = false) => game.hear({ midi, time: performance.now(), legato });
    const [a, b, c, d] = game.notes.map((note) => note.midi);
    hear(a);
    hear(a);
    expect(game.message).toEqual({ text: 'Note 1 again. Note 2 is higher.', tone: '' });
    hear(b);
    hear(c);
    hear(a);
    expect(game.message).toEqual({ text: 'Note 1 again. Play on up to note 4.', tone: '' });
    // Hammered on, it goes on with the run as well.
    hear(b, true);
    expect(game.message.text).toBe('Note 2 again. Play on up to note 4.');
    hear(c);
    expect([game.found, game.message.tone]).toEqual([3, '']);
    // Out of turn it is a try like any other.
    hear(b);
    expect(game.message.tone).toBe('bad');
    hear(a);
    hear(b);
    hear(c);
    hear(d);
    expect(game.phase).toBe('clear');
  });
  it('takes the notes of the guitar, but neither its own sound nor slides on the way', () => {
    const { game, plucked } = start({ answer: 'guitar' });
    const hear = (midi: number, legato = false) => game.hear({ midi, time: performance.now(), legato });
    vi.advanceTimersByTime(1000);
    hear(50);
    expect(game.message.text).toBe('Right note, but wanted an octave higher.');
    hear(61, true);
    expect(game.message.text).toBe('Right note, but wanted an octave higher.');
    hear(62);
    expect(game.found).toBe(1);
    expect(plucked).toEqual([]);
    game.listen();
    hear(64);
    expect(game.found).toBe(1);
  });
});

describe('another tuning', () => {
  it('is known when the guitar is tuned down as a whole', () => {
    const down = tuning.map((note) => note - 1);
    expect(fromStandard(tuning)).toBe(0);
    expect(fromStandard(down)).toBe(1);
    // Drop C sharp becomes drop D, but DADGAD is a tuning of its own.
    expect(fromStandard([...down.slice(0, -1), 37])).toBe(1);
    expect(fromStandard([62, 57, 55, 50, 45, 38])).toBe(0);
  });
  it('moves all that sounds, but no fret', () => {
    const down = shifted(solo, -1);
    expect(shifted(down, 1)).toEqual(solo);
    expect(down.key).toEqual({ root: 8, minor: true });
    expect(down.notes[0]).toEqual({ ...notes[0], midi: notes[0].midi - 1 });
  });
});

describe('bent notes', () => {
  /** The second note is pulled up a whole step. */
  const bent = notes.map((note, i) =>
    i === 1
      ? {
          ...note,
          bend: 2,
          glide: [
            [0, 0],
            [0.5, 2],
          ] as [number, number][],
        }
      : note,
  );
  function bending(answer: EarOptions['answer']) {
    const glides: unknown[] = [];
    const sound: EarSound = {
      resume() {},
      setTone() {},
      hold: () => null,
      thud() {},
      loading: () => null,
      now: () => performance.now() / 1000,
      latency: () => 0,
      pluck: (_midi, _at, _length, _volume, glide) => glides.push(glide),
      chord() {},
      click() {},
      stop() {},
      close() {},
    };
    const game = new EarGameState({ ...solo, notes: bent }, { ...options, answer }, sound, () => {});
    return { game, glides };
  }
  it('sound bent, and are found where the bend starts', () => {
    const { game, glides } = bending('tap');
    game.listen();
    expect(glides).toEqual([
      undefined,
      [
        [0, 0],
        [0.225, 2],
      ],
      undefined,
      undefined,
    ]);
    game.pick({ string: 2, fret: 7 });
    expect(game.message.text).toBe(
      'Right. Note 2 is bent up a whole step: tap the fret where the bend starts.',
    );
    game.pick({ string: 1, fret: 7 });
    expect(game.message.text).toMatch(/^That is where the bend ends/);
    game.pick({ string: 1, fret: 5 });
    expect(game.found).toBe(2);
    expect(glides[glides.length - 1]).toEqual([
      [0, 0],
      [0.45, 2],
    ]);
  });
  it('are found on the guitar once the bend arrives, and may come down again', () => {
    const { game } = bending('guitar');
    vi.advanceTimersByTime(1000);
    const hear = (midi: number, legato = false) => game.hear({ midi, time: performance.now(), legato });
    hear(62);
    hear(64);
    expect([game.found, game.message.text]).toEqual([1, 'Right start. Now bend it up.']);
    hear(65, true);
    expect(game.found).toBe(1);
    hear(66, true);
    expect(game.found).toBe(2);
    // The next note is 67: neither overshooting nor letting go counts as one.
    hear(67, true);
    hear(64, true);
    expect(game.found).toBe(2);
    hear(67);
    expect(game.found).toBe(3);
  });
  it('may be played again on the way to a later note', () => {
    const { game } = bending('guitar');
    vi.advanceTimersByTime(1000);
    const hear = (midi: number, legato = false) => game.hear({ midi, time: performance.now(), legato });
    for (const midi of [62, 64]) hear(midi);
    hear(62);
    expect(game.message).toEqual({ text: 'Note 1 again. Note 2 is higher.', tone: '' });
    hear(64);
    hear(66, true);
    hear(62);
    hear(64);
    hear(66, true);
    expect([game.found, game.message.tone]).toEqual([2, '']);
    hear(67);
    expect(game.found).toBe(3);
  });
  it('count in time wherever the pitch is on its way', () => {
    for (const [midi, text] of [
      [65, 'Piece 1 done!'],
      [66, 'Piece 1 done!'],
      [67, '1 of 4 notes missed. Note 2: heard G, not E'],
    ] as const) {
      const { game } = bending('guitar');
      game.play();
      playPass(game, all, 0, (i) => (i === 1 ? midi : game.notes[i].midi));
      expect(game.message.text).toBe(text);
    }
  });
});

describe('playing in time', () => {
  it('goes on to the next piece after a clean pass, at the same tempo', () => {
    const { game, saved } = start({ mode: 'beat', tempo: 80 });
    game.play();
    playPass(game, all, 0.03);
    expect([game.phase, game.message.text]).toEqual(['clear', 'Piece 1 done!']);
    vi.advanceTimersByTime(1600);
    expect([game.index, game.pass !== null, saved]).toEqual([1, true, [0, 4]]);
    playPass(game, all, 0.03);
    expect(game.phase).toBe('done');
  });
  it('gets faster by itself until the piece is learned, and slower after two failed passes', () => {
    const { game } = start({ mode: 'beat', tempo: 'auto' });
    game.play();
    for (const tempo of [60, 70]) {
      expect([game.tempo, game.learned.size]).toEqual([tempo, 0]);
      playPass(game, all);
      expect(game.message.text).toBe(`Clean, now ${tempo + 10} %`);
      vi.advanceTimersByTime(1600);
      expect([game.index, game.pass !== null, game.takes.length > 1]).toEqual([0, true, true]);
    }
    for (const _ of [1, 2]) {
      playPass(game, [0]);
      vi.advanceTimersByTime(FALL * 1000);
    }
    expect([game.tempo, game.message.text]).toEqual([
      70,
      expect.stringContaining('A little slower, now 70 %'),
    ]);
    for (const _ of [1, 2]) {
      playPass(game, all);
      vi.advanceTimersByTime(1600);
    }
    expect([game.index, game.tempo, [...game.learned]]).toEqual([1, 60, [0]]);
  });
  it('counts missed notes and strokes too many, and plays it once more', () => {
    const { game } = start({ mode: 'beat' });
    game.play();
    playPass(game, [0, 2, 3], 0.09);
    expect(game.message.text).toBe('1 of 4 notes missed. Note 2: not heard');
    // The black hole takes the ship back before the next pass.
    expect(game.fell).not.toBeNull();
    vi.advanceTimersByTime(FALL * 1000);
    expect([game.playing, game.fell]).toEqual([true, null]);
    playPass(game, [0, 0, 1, 2, 3]);
    expect([game.message.text, game.index]).toEqual(['A stroke too many', 0]);
  });
  it('waits when nobody plays', () => {
    const { game } = start({ mode: 'beat' });
    game.play();
    playPass(game, []);
    vi.advanceTimersByTime(5000);
    expect(game.playing).toBe(false);
    expect(game.message.text).toMatch(/^Nothing heard/);
  });
  it('checks the pitch of the guitar in any octave and its own delay', () => {
    const { game } = start({ mode: 'beat', answer: 'guitar', delay: { tap: 0, guitar: 120 } });
    game.play();
    playPass(game, all, 0.12, (i) => game.notes[i].midi - 12);
    expect(game.phase).toBe('clear');
    game.choose(0, 1);
    game.play();
    playPass(game, all, 0.12, (i) => game.notes[i].midi + (i === 2 ? 1 : 0));
    expect(game.message.text).toBe('1 of 4 notes missed. Note 3: heard G♯, not G');
  });
  it('forgives noise and late strokes when loose, and says what was wrong', () => {
    const noisy = (accuracy: EarOptions['accuracy'], late: number) => {
      const { game } = start({ mode: 'beat', answer: 'guitar', accuracy });
      const speed = game.tempo / 100;
      game.play();
      const begin = performance.now();
      const at = (i: number, off: number) => {
        const time = begin + 250 + ((game.notes[i].time - game.notes[0].time + 2) / speed + off) * 1000;
        vi.advanceTimersByTime(time - performance.now());
      };
      const hear = (midi: number) => game.hear({ midi, time: performance.now(), legato: false });
      for (const i of all) {
        // A muted string just before the second note.
        if (i === 1) at(i, late - 0.1);
        if (i === 1) hear(45);
        at(i, late);
        hear(game.notes[i].midi);
      }
      while (game.pass) vi.advanceTimersByTime(20);
      return game.message.text;
    };
    expect(noisy('loose', 0.18)).toBe('Piece 1 done!');
    expect(noisy('loose', 0.4)).toBe('Piece 1 done!');
    expect(noisy('normal', 0.02)).toBe('A stroke too many');
    expect(noisy('normal', 0.26)).toBe('4 of 4 notes missed. Note 1: 260 ms too late');
  });
  it('keeps the signal of a pass to look at', () => {
    const { game } = start({ answer: 'guitar', delay: { tap: 0, guitar: 100 } });
    game.watch(60.2, [-40, -30]);
    expect([game.recent.pitch.length, game.recent.levels.length]).toEqual([1, 2]);
    vi.advanceTimersByTime(6000);
    game.watch(null, [-60]);
    expect(game.recent.levels).toHaveLength(1);
    // Stopped before the first note: nothing to look at.
    inTime(game);
    game.play();
    game.stop();
    game.play();
    const ms = 250 + (2 / 0.6) * 1000 + 100;
    vi.advanceTimersByTime(ms);
    game.watch(62, [-50, -20]);
    game.hear({ midi: 62, time: performance.now(), legato: false });
    expect(game.takes).toHaveLength(1);
    const [take] = game.takes;
    // The delay is taken out, as it is for judging.
    expect(take.levels[1][0]).toBeCloseTo(0, 2);
    expect(take.levels[1][0] - take.levels[0][0]).toBeCloseTo(0.0018, 5);
    expect(take.strokes).toMatchObject([{ midi: 62, kind: 'hit', note: 0 }]);
    game.choose(1, 2);
    expect(game.takes).toEqual([]);
  });
  it('plays several pieces in a round, all of them once', () => {
    const three = { ...solo, cuts: [0, 1, 4] };
    const { game } = start({ mode: 'beat' });
    const made = new EarGameState(
      three,
      game.options,
      (game as unknown as { sound: EarSound }).sound,
      () => {},
    );
    made.choose(0, 2);
    made.play();
    playPass(made, all);
    expect([made.phase, made.message.text]).toEqual(['clear', 'Pieces 1 to 2 done! Once more.']);
    vi.advanceTimersByTime(1600);
    expect([made.step, made.pass !== null]).toEqual([{ from: 0, to: 2 }, true]);
    made.choose(0, 3);
    made.play();
    playPass(made, [...all, 4, 5, 6, 7]);
    expect(made.phase).toBe('done');
  });
  it('another tempo or way to play begins the piece anew', () => {
    const { game } = start({ mode: 'beat' }, 1);
    game.play();
    game.setOptions({ ...game.options, tempo: 80 });
    expect([game.pass, game.index, game.phase, game.message.text]).toEqual([null, 1, 'time', 'Tempo 80 %']);
    game.setOptions({ ...game.options, mode: 'calm' });
    expect([game.index, game.phase, game.found]).toEqual([1, 'find', 0]);
  });
});

it('measures the delay from strokes on the clicks', () => {
  const { game } = start();
  let found: number | null = 0;
  game.measure((delay) => (found = delay));
  vi.advanceTimersByTime(400 + 110);
  for (let i = 0; i < MEASURE_CLICKS; i++) {
    game.strike();
    vi.advanceTimersByTime(600);
  }
  vi.advanceTimersByTime(1000);
  expect(found).toBeCloseTo(110, -1);
  expect(delayOf([1.2, 1.8])).toBeNull();
});

describe('the recorded guitar', () => {
  const recordings = [40, 45, 50].flatMap((midi) => [1, 2].map((take) => ({ midi, take })));
  it('plays a pitch from the nearest recording, its takes in turn', () => {
    expect(recordingFor(recordings, 44, 0)).toEqual({ midi: 45, take: 1 });
    expect(recordingFor(recordings, 44, 1)).toEqual({ midi: 45, take: 2 });
    expect(recordingFor(recordings, 30, 2)).toEqual({ midi: 40, take: 1 });
    expect(recordingFor([], 44, 0)).toBeUndefined();
  });
  it('starts with the stroke, whatever silence comes before', () => {
    const samples = new Float32Array(4410);
    samples.fill(0.001, 0, 882).fill(0.5, 882);
    expect(strokeOf(samples, 44100)).toBeCloseTo(0.018, 4);
  });
  it('is waited for, and a later tap takes over', async () => {
    let there = () => {};
    let loading: Promise<void> | null = new Promise((resolve) => (there = resolve));
    const plucked: number[] = [];
    const sound: EarSound = {
      resume() {},
      setTone() {},
      hold: () => null,
      thud() {},
      loading: () => loading,
      now: () => 0,
      latency: () => 0,
      pluck: (midi) => plucked.push(midi),
      chord() {},
      click() {},
      stop() {},
      close() {},
    };
    const game = new EarGameState({ ...solo }, options, sound, () => {});
    game.listen();
    game.listen();
    expect(plucked).toEqual([]);
    loading = null;
    there();
    await Promise.resolve();
    expect(plucked).toEqual(game.notes.map((note) => note.midi));
    game.dispose();
  });
});

describe('the recording as the band', () => {
  const run = (backing: EarOptions['backing'], there: boolean) => {
    const sounds = { clicks: 0, chords: 0, started: [] as number[][], stopped: 0 };
    const sound: EarSound = {
      resume() {},
      setTone() {},
      hold: () => null,
      thud() {},
      loading: () => null,
      now: () => performance.now() / 1000,
      latency: () => 0,
      pluck() {},
      chord: () => void sounds.chords++,
      click: (_at, _strong, soft) => void (soft || sounds.clicks++),
      stop() {},
      close() {},
    };
    const band = {
      start: (_: unknown, from: number, to: number, speed: number) => {
        sounds.started.push([from, to, speed]);
        return there;
      },
      stop: () => void sounds.stopped++,
    };
    const game = new EarGameState(
      { ...solo },
      { ...options, backing },
      sound,
      () => {},
      0,
      () => {},
      band,
    );
    game.play();
    game.dispose();
    return sounds;
  };
  it('replaces the clicks after the count-in, and no chords sound', () => {
    const withBand = run('song', true),
      without = run('song', false);
    expect(withBand.started).toHaveLength(1);
    expect(withBand.clicks).toBe(4);
    expect(without.clicks).toBeGreaterThan(4);
    expect(withBand.chords + without.chords).toBe(0);
    expect(withBand.stopped).toBeGreaterThan(0);
  });
  it('is not asked when something else shall accompany', () => {
    expect(run('chords', true).started).toEqual([]);
    expect(run('chords', true).chords).toBeGreaterThan(0);
  });
});

describe('double stops', () => {
  /** The second note is struck on two strings. */
  const both = notes.map((note, i) =>
    i === 1 ? { ...note, along: [{ midi: tuning[2] + 5, string: 2, fret: 5 }] } : note,
  );
  function twoStrings(change: Partial<EarOptions> = {}) {
    const made = start(change);
    return new EarGameState(
      { ...solo, notes: both },
      { ...options, ...change },
      (made.game as unknown as { sound: EarSound }).sound,
      () => {},
    );
  }
  it('are tapped one string after the other, in any order', () => {
    const game = twoStrings();
    game.pick(notes[0]);
    game.pick({ string: 2, fret: 5 });
    expect([game.found, game.isHalf({ string: 2, fret: 5 })]).toEqual([1, true]);
    game.pick(notes[1]);
    expect(game.found).toBe(2);
  });
  it('want both strings of the guitar, and say so', () => {
    const game = twoStrings({ answer: 'guitar' });
    const hear = (midi: number, chord?: boolean) => {
      vi.advanceTimersByTime(600);
      game.hear({ midi, time: performance.now(), legato: false, ...(chord ? { chord } : {}) });
    };
    hear(notes[0].midi);
    expect(game.chordsNow(0)).toHaveLength(1);
    hear(notes[1].midi);
    expect([game.found, game.missed, game.message.tone]).toEqual([1, null, '']);
    hear(notes[1].midi, true);
    expect(game.found).toBe(2);
  });
  it.each([
    ['loose', 4],
    ['normal', 3],
  ] as const)('in time, %s, count with one string alone or not', (accuracy, hits) => {
    const game = twoStrings({ answer: 'guitar', accuracy });
    inTime(game);
    game.play();
    playPass(game, all, 0, (i) => notes[i].midi);
    expect(game.takes[0].strokes.filter((stroke) => stroke.kind === 'hit')).toHaveLength(hits);
  });
});

describe('the difficulty', () => {
  it('easy shows the place of every next note, also in time', () => {
    const { game } = start({ help: 'place' });
    expect([game.shown, game.nextShown()]).toEqual([true, 0]);
    game.pick(notes[0]);
    expect([game.shown, game.nextShown()]).toEqual([true, 1]);
    inTime(game);
    game.play();
    expect(game.nextShown()).toBe(0);
    vi.advanceTimersByTime(250 + (2 / (game.tempo / 100)) * 1000);
    game.strike();
    expect(game.nextShown()).toBe(1);
  });
  it('medium tells the names only, hard nothing', () => {
    const names = start({ help: 'names' }).game,
      ear = start().game;
    expect([names.namedAt(0), names.nextShown(), ear.namedAt(0), ear.nextShown()]).toEqual([
      true,
      -1,
      false,
      -1,
    ]);
  });
});

describe('playing the piece by itself', () => {
  it('plays a new piece once, when the guitar is still', () => {
    const { game } = start({ autoListen: 3, answer: 'guitar' });
    for (let i = 0; i < 20; i++) {
      game.watch(60, [-20]);
      vi.advanceTimersByTime(100);
    }
    expect(game.playing).toBe(false);
    vi.advanceTimersByTime(1000);
    expect(game.playing).toBe(true);
    vi.advanceTimersByTime(4000);
    expect([game.playing, game.phase]).toEqual([false, 'find']);
  });
  it('waits while the settings are open, and never does it when switched off', () => {
    const { game } = start({ autoListen: 3 });
    game.pause(true);
    vi.advanceTimersByTime(3000);
    expect(game.playing).toBe(false);
    const off = start().game;
    vi.advanceTimersByTime(3000);
    expect(off.playing).toBe(false);
  });
  it('plays it again after so many wrong notes', () => {
    const { game } = start({ autoListen: 2 });
    vi.advanceTimersByTime(4500);
    game.pick({ string: 2, fret: 5 });
    vi.advanceTimersByTime(2000);
    expect(game.playing).toBe(false);
    game.pick({ string: 2, fret: 5 });
    vi.advanceTimersByTime(1200);
    expect(game.playing).toBe(true);
  });
  it('plays it again after failed passes, goes on with the next pass, and on to the next step', () => {
    const { game } = start({ autoListen: 2 });
    inTime(game);
    game.play();
    playPass(game, [0]);
    vi.advanceTimersByTime(FALL * 1000 + 50);
    expect(game.pass).not.toBeNull();
    playPass(game, [0]);
    vi.advanceTimersByTime(FALL * 1000 + 300);
    expect([game.playing, game.pass]).toEqual([true, null]);
    vi.advanceTimersByTime(8000);
    expect(game.pass).not.toBeNull();
    game.play();
    playPass(game, all);
    vi.advanceTimersByTime(1600);
    expect([game.index, game.phase, game.playing, game.pass]).toEqual([1, 'time', true, null]);
  });
});

describe('dead notes and harmonics', () => {
  const change = (i: number, part: Partial<EarNote>) => {
    const made = start({ answer: 'guitar' }).game;
    made.solo.notes = notes.map((note, k) => (k === i ? { ...note, ...part } : note));
    made.choose(0, 1);
    return made;
  };
  beforeEach(() => void vi.advanceTimersByTime(50));
  const dull = () => ({ midi: -1, time: performance.now(), legato: false, dead: true });
  const sound = (midi: number) => ({ midi, time: performance.now(), legato: false });
  it('asks for the dead note, shows its place, and takes a dull stroke only', () => {
    const game = change(0, { dead: true });
    expect([game.shown, game.nextShown(), game.deadNow(performance.now())]).toEqual([true, 0, true]);
    game.hear(sound(notes[0].midi));
    expect(game.found).toBe(0);
    game.hear(dull());
    expect(game.found).toBe(1);
    expect(game.shown).toBe(false);
  });
  it('takes a tap on the right string, wherever it is damped', () => {
    const game = change(0, { dead: true });
    game.pick({ string: 0, fret: 5 });
    expect(game.found).toBe(0);
    game.pick({ string: 2, fret: 5 });
    expect(game.found).toBe(1);
  });
  it('counts in time like any note', () => {
    const game = change(1, { dead: true });
    game.setOptions({ ...game.options, accuracy: 'strict' });
    inTime(game);
    game.play();
    const { pass } = game;
    while (game.timeAt(performance.now())! < notes[1].time) vi.advanceTimersByTime(5);
    game.hear(sound(notes[1].midi));
    expect(pass!.hits.has(1)).toBe(false);
    game.hear(dull());
    expect(pass!.hits.has(1)).toBe(true);
  });
  it('accepts a harmonic as it sounds and as it is fretted, with its bend', () => {
    for (const up of [0, 12, 1, 13]) {
      const game = change(0, {
        harmonic: 12,
        bend: 1,
        glide: [
          [0, 0],
          [1, 1],
        ],
      });
      game.hear(sound(notes[0].midi + up));
      expect([up, game.found]).toEqual([up, up % 12 ? 1 : 0]);
    }
    const plain = change(0, { harmonic: 12 });
    plain.hear(sound(notes[0].midi + 12));
    expect(plain.found).toBe(1);
  });
});

it('tells the next note after some seconds of searching, not while the piece plays', () => {
  const { game } = start({ reveal: 2 });
  vi.advanceTimersByTime(3000);
  expect(game.hint).toBe(false);
  game.listen();
  while (game.playing) vi.advanceTimersByTime(50);
  vi.advanceTimersByTime(1500);
  game.pick({ string: 2, fret: 5 });
  expect([game.hint, game.namedAt(0)]).toEqual([false, false]);
  vi.advanceTimersByTime(600);
  expect([game.hint, game.namedAt(0), game.namedAt(1), game.shown]).toEqual([true, true, false, true]);
  game.pick(notes[0]);
  expect([game.hint, game.namedAt(1)]).toEqual([false, false]);
  vi.advanceTimersByTime(2100);
  expect(game.namedAt(1)).toBe(true);
});

it('goes on in time while only one of two strings was found', () => {
  const { game } = start();
  game.solo.notes = notes.map((note, i) =>
    i ? note : { ...note, along: [{ midi: note.midi + 5, string: 1, fret: 8 }] },
  );
  game.choose(0, 1);
  game.pick(notes[0]);
  expect(game.isHalf(notes[0])).toBe(true);
  inTime(game);
  expect([game.half, game.isHalf(notes[0])]).toEqual([null, false]);
});
