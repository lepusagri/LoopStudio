import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EarSound } from './earAudio';
import type { EarSolo } from './earGameState';
import { tuning } from './music';
import { arc, bendMark, layWorld, onBend } from './rockerActor';
import { RockerGame, type Move, type RockerOptions } from './rockerState';
import { scoreGrid, type EarNote } from './soloEar';

const grid = scoreGrid(
  [0, 2, 4, 6].map((time, i) => ({ time, bar: i + 1 })),
  { numerator: 4, denominator: 4 },
  120,
);
/** Two pieces of four quarters; the third note of the second one is bent a whole step. */
const spots = [
  [2, 5],
  [2, 7],
  [1, 5],
  [0, 5],
  [1, 8],
  [1, 5],
  [2, 7],
  [1, 5],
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
    tied: i === 4,
    along: [],
    ...(i === 6
      ? {
          bend: 2,
          glide: [
            [0, 0],
            [0.5, 2],
          ] as [number, number][],
        }
      : {}),
  };
});
const solo: EarSolo = {
  notes,
  grid,
  chords: [],
  strings: tuning,
  key: { root: 9, minor: true },
  cuts: [0, 4],
};
const options: RockerOptions = {
  help: 'ear',
  length: 'medium',
  level: 'medium',
  answer: 'tap',
  accuracy: 'normal',
  guitar: 'crunch',
  backing: 'song',
  autoListen: 0,
  reveal: 0,
  delay: { tap: 0, guitar: 0 },
  mode: 'calm',
  back: 'piece',
  tempo: 100,
  listen: 100,
  strings: false,
  land: 'change',
  board: true,
  follow: true,
};
function start(change: Partial<RockerOptions> = {}, piece = 0) {
  const sound: EarSound = {
    resume() {},
    setTone() {},
    hold: () => null,
    thud() {},
    loading: () => null,
    now: () => performance.now() / 1000,
    latency: () => 0,
    pluck() {},
    chord() {},
    click() {},
    stop() {},
    close() {},
  };
  const moves: Move[] = [],
    reached: number[] = [];
  const game = new RockerGame(
    solo,
    { ...options, ...change },
    sound,
    () => {},
    (move) => moves.push(move),
    piece,
    (next) => reached.push(next),
  );
  return { game, moves, reached };
}
const press = (game: RockerGame, i: number) => {
  game.press(notes[i], 100);
  game.release();
};
const pass = (ms: number) => vi.advanceTimersByTime(ms);
const heard = (game: RockerGame, midi: number, legato = false) =>
  game.hear({ midi, time: performance.now(), legato });
/** Waits until note `i` is due, from play() at `begin` on. */
const until = (begin: number, i: number, piece = 0) =>
  pass(begin + 250 + (notes[i].time - notes[piece * 4].time + 2) * 1000 - performance.now());

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => vi.useRealTimers());

describe('at my pace', () => {
  it('jumps with every right note and goes on to the next piece', () => {
    const { game, moves, reached } = start();
    expect(game.hint).toBe(true);
    for (const i of [0, 1, 2, 3]) {
      press(game, i);
      expect(game.at).toBe(i + 1);
    }
    expect(moves.filter((move) => move.kind === 'jump')).toHaveLength(4);
    pass(400);
    expect(moves[moves.length - 1].kind).toBe('clear');
    expect(reached).toEqual([1]);
    pass(1600);
    expect(game.phase).toBe('demo');
    expect(game.piece).toBe(1);
    pass(3000);
    expect(game.phase).toBe('turn');
  });
  it.each([
    ['one', 1],
    ['piece', 0],
  ] as const)('tumbles back after a wrong note: %s', (back, goal) => {
    const { game, moves } = start({ back });
    press(game, 0);
    press(game, 1);
    press(game, 3);
    expect(game.phase).toBe('fall');
    expect(game.message.text).toBe('Wrong! The wanted note is lower.');
    expect(moves[moves.length - 1]).toMatchObject({ kind: 'fall', path: [2, 1, 0].slice(0, 3 - goal) });
    press(game, 2);
    pass(2000);
    expect(game.at).toBe(goal);
    expect(game.phase).toBe('turn');
    expect(game.known.has(1)).toBe(true);
  });
  it('can send back to the start of the solo', () => {
    const { game } = start({ back: 'solo' }, 1);
    press(game, 0);
    pass(2500);
    expect(game.at).toBe(0);
  });
  it('needs a bend to get over the monster', () => {
    const { game } = start({}, 1);
    press(game, 4);
    press(game, 5);
    expect(game.gapBefore(6)).toBe('monster');
    game.press(notes[6], 100);
    expect(game.phase).toBe('hover');
    game.pull(80);
    expect(game.phase).toBe('hover');
    game.release();
    expect(game.phase).toBe('fall');
    pass(2000);
    press(game, 4);
    press(game, 5);
    game.press(notes[6], 100);
    game.pull(54);
    expect(game.at).toBe(7);
    game.release();
    press(game, 7);
    pass(400);
    expect(game.phase).toBe('done');
  });
  it('bends by itself when played with the keys', () => {
    const { game } = start({}, 1);
    press(game, 4);
    press(game, 5);
    game.press(notes[6], 0, true);
    pass(400);
    expect(game.at).toBe(7);
  });
});

describe('the guitar', () => {
  it('follows the bend up and ignores it coming down again', () => {
    const { game } = start({ answer: 'guitar' }, 1);
    heard(game, notes[4].midi);
    heard(game, notes[5].midi);
    heard(game, notes[6].midi);
    expect(game.phase).toBe('hover');
    game.watch(notes[6].midi + 1);
    expect(game.phase).toBe('hover');
    game.watch(notes[6].midi + 1.8);
    expect(game.at).toBe(7);
    heard(game, notes[6].midi, true);
    expect(game.phase).toBe('turn');
    heard(game, notes[7].midi);
    pass(400);
    expect(game.phase).toBe('done');
  });
  it('lets a smaller bend do when loose, and gives up on none', () => {
    const { game } = start({ answer: 'guitar', accuracy: 'loose' }, 1);
    heard(game, notes[4].midi);
    heard(game, notes[5].midi);
    heard(game, notes[6].midi);
    game.watch(notes[6].midi + 0.9);
    expect(game.at).toBe(7);
    const other = start({ answer: 'guitar' }, 1).game;
    for (const i of [4, 5, 6]) heard(other, notes[i].midi);
    pass(3000);
    expect(other.phase).toBe('fall');
  });
  it('ignores pitches passed on the way, but not a wrong stroke', () => {
    const { game } = start({ answer: 'guitar' });
    heard(game, notes[0].midi);
    heard(game, notes[1].midi - 1, true);
    expect(game.phase).toBe('turn');
    heard(game, notes[1].midi + 12);
    expect(game.at).toBe(2);
    heard(game, notes[1].midi - 1);
    expect(game.phase).toBe('fall');
  });
});

describe('in time', () => {
  it('jumps on the beat through the piece', () => {
    const { game } = start({ mode: 'beat' });
    expect(game.phase).toBe('idle');
    const begin = performance.now();
    game.play();
    for (const i of [0, 1, 2, 3]) {
      until(begin, i);
      game.press(null);
      expect(game.at).toBe(i + 1);
    }
    pass(400);
    expect(game.phase).toBe('clear');
  });
  it('falls without a stroke and starts again by itself', () => {
    const { game } = start({ mode: 'beat' });
    const begin = performance.now();
    game.play();
    until(begin, 0);
    expect(game.phase).toBe('turn');
    pass(200);
    expect(game.phase).toBe('fall');
    pass(1200);
    expect(game.running).toBe(true);
    expect(game.at).toBe(0);
  });
  it('hears the guitar late, by its own clock', () => {
    const { game } = start({ mode: 'beat', answer: 'guitar' });
    const begin = performance.now();
    game.play();
    for (const i of [0, 1, 2, 3]) {
      until(begin, i);
      const time = performance.now();
      pass(150);
      game.hear({ midi: notes[i].midi, time, legato: false });
      expect(game.at).toBe(i + 1);
    }
  });
  it('forgives one note in four when loose', () => {
    const { game } = start({ mode: 'beat', answer: 'guitar', accuracy: 'loose' });
    const begin = performance.now();
    game.play();
    for (const i of [0, 2, 3]) {
      until(begin, i);
      heard(game, notes[i].midi);
      expect(game.at).toBe(i + 1);
    }
  });
  it('goes on over a monster, or falls when the bend does not come', () => {
    const play = (bends: boolean) => {
      const { game } = start({ mode: 'beat' }, 1);
      const begin = performance.now();
      game.play();
      for (const i of [4, 5]) {
        until(begin, i, 1);
        game.press(null);
        game.release();
      }
      until(begin, 6, 1);
      game.press(null, 100);
      pass(100);
      if (bends) game.pull(50);
      until(begin, 7, 1);
      if (bends) {
        game.release();
        game.press(null);
      }
      pass(500);
      return game;
    };
    expect(play(true).phase).toBe('done');
    expect(play(false).at).toBeLessThan(8);
  });
});

describe('the picture', () => {
  it('stands in the order of the notes, higher ones further up', () => {
    const { game } = start();
    const { platforms, monsters, rings, bends } = layWorld(game);
    expect(platforms).toHaveLength(9);
    platforms.slice(1).forEach((platform, i) => {
      expect(platform.x).toBeGreaterThan(platforms[i].x + platforms[i].w);
    });
    expect(platforms[4].y).toBeLessThan(platforms[1].y);
    expect(monsters.map((one) => one.note)).toEqual([6]);
    // The bend leads from the height of the fretted note to that of its platform, true to the pitch.
    const [bend] = bends,
      step = (platforms[1].y - platforms[2].y) / 2;
    expect(bend).toMatchObject({ note: 6, high: 2 * step });
    expect(onBend(bend, 1).y).toBeCloseTo(platforms[7].y);
    expect(onBend(bend, 0.5).y).toBeCloseTo(platforms[7].y + step);
    expect(bend.y).toBeCloseTo(platforms[2].y);
    // A wide leap and a pull-off.
    expect(rings.map((one) => one.note)).toEqual([3, 5]);
  });
  it('writes bends as in tablature', () => {
    expect([1, 2, 3, 4].map(bendMark)).toEqual(['½', '1', '1½', '2']);
  });
  it('jumps over the top and lands', () => {
    expect(arc(0, -40, -90, 0)).toBeCloseTo(0);
    expect(arc(0, -40, -90, 1)).toBeCloseTo(-40);
    expect(Math.min(...[0.3, 0.4, 0.5, 0.6, 0.7].map((part) => arc(0, -40, -90, part)))).toBeLessThan(-80);
  });
});

describe('a range of pieces', () => {
  it('runs through without a stop and starts over', () => {
    const { game, moves, reached } = start();
    game.cuts = [0, 2, 4, 6];
    game.choose(1, 3);
    expect([game.at, game.span]).toEqual([2, { from: 1, to: 3 }]);
    for (const i of [2, 3, 4]) press(game, i);
    expect([game.at, game.phase]).toEqual([5, 'turn']);
    press(game, 0);
    pass(3000);
    // A wrong note leads back to the start of the range, not of the piece.
    expect(game.at).toBe(2);
    for (const i of [2, 3, 4, 5]) press(game, i);
    pass(400);
    expect(game.phase).toBe('clear');
    pass(1600);
    expect([game.at, game.phase, reached]).toEqual([2, 'turn', []]);
    expect(moves[moves.length - 1].kind).toBe('home');
    game.goTo(0);
    expect(game.span).toBeNull();
  });
  it('can be the whole solo, up to the stage', () => {
    const { game } = start();
    game.choose(0, 2);
    for (const i of [0, 1, 2, 3, 4, 5]) press(game, i);
    game.press(notes[6], 100);
    game.pull(200);
    game.release();
    press(game, 7);
    pass(400);
    expect(game.phase).toBe('done');
  });
});

describe('double stops', () => {
  const both = notes.map((note, i) =>
    i === 1 ? { ...note, along: [{ midi: tuning[1] + 5, string: 1, fret: 5 }] } : note,
  );
  const jump = (change: Partial<RockerOptions>) => {
    const { game } = start(change);
    (game as { solo: EarSolo }).solo = { ...solo, notes: both };
    return game;
  };
  it('take either string as a tap', () => {
    const game = jump({});
    press(game, 0);
    game.press({ string: 1, fret: 5 }, 100);
    expect(game.at).toBe(2);
  });
  it('want both strings of the guitar; one alone is no fall', () => {
    const game = jump({ answer: 'guitar' });
    heard(game, notes[0].midi);
    pass(400);
    expect(game.chordsNow()).toHaveLength(1);
    heard(game, notes[1].midi);
    expect([game.at, game.phase]).toEqual([1, 'turn']);
    pass(400);
    game.hear({ midi: notes[1].midi, time: performance.now(), legato: false, chord: true });
    expect(game.at).toBe(2);
  });
});

describe('the difficulty', () => {
  it('easy shows each next note, medium its name, hard nothing', () => {
    const seen = (['place', 'names', 'ear'] as const).map((help) => {
      const { game } = start({ help });
      press(game, 0);
      return [game.shown, game.labelOf(1), game.labelOf(6)];
    });
    expect(seen).toEqual([
      [true, 'D', 'D↑'],
      [false, 'D', 'D↑'],
      [false, '?', '?'],
    ]);
  });
});

describe('dead notes and playing by itself', () => {
  const guitar = { answer: 'guitar', land: 'canyon' } as const;
  beforeEach(() => void vi.advanceTimersByTime(50));
  const dull = () => ({ midi: -1, time: performance.now(), legato: false, dead: true });
  it('jumps on with a dull stroke, and does not fall for a note that sounds', () => {
    const { game } = start(guitar);
    const before = solo.notes;
    solo.notes = notes.map((note, i) => (i ? note : { ...note, dead: true }));
    expect([game.shown, game.deadNow()]).toEqual([true, true]);
    game.hear({ midi: 70, time: performance.now(), legato: false });
    expect([game.at, game.phase]).toEqual([0, 'turn']);
    game.hear(dull());
    expect(game.at).toBe(1);
    solo.notes = before;
  });
  it('plays a new piece once and again after so many falls', () => {
    const { game } = start({ autoListen: 2 });
    vi.advanceTimersByTime(1200);
    expect(game.phase).toBe('demo');
    vi.advanceTimersByTime(3500);
    expect(game.phase).toBe('turn');
    for (const phase of ['turn', 'demo']) {
      press(game, 0);
      vi.advanceTimersByTime(1000);
      press(game, 3);
      vi.advanceTimersByTime(3000);
      expect(game.phase).toBe(phase);
    }
  });
  it('goes on where it was when one only falls back one jump', () => {
    const { game } = start({ autoListen: 1, back: 'one' });
    vi.advanceTimersByTime(5000);
    press(game, 0);
    vi.advanceTimersByTime(500);
    press(game, 1);
    vi.advanceTimersByTime(500);
    press(game, 0);
    vi.advanceTimersByTime(6500);
    expect([game.phase, game.at]).toEqual(['turn', 1]);
  });
});

it('tells the next note after some seconds at one’s own pace', () => {
  const { game } = start({ reveal: 2 });
  press(game, 0);
  vi.advanceTimersByTime(1500);
  expect([game.labelOf(1), game.shown]).toEqual(['?', false]);
  vi.advanceTimersByTime(600);
  expect([game.labelOf(1), game.labelOf(2), game.shown]).toEqual(['D', '?', true]);
});

describe('going on after a mistake', () => {
  const on = { back: 'none' } as const;
  it('stays at the same note when searching, and plays it after some tries', () => {
    const { game, moves } = start({ ...on, autoListen: 3 });
    press(game, 0);
    press(game, 3);
    expect([game.at, game.phase]).toEqual([1, 'turn']);
    expect(moves[moves.length - 1]).toEqual({ kind: 'stumble', monster: null });
    press(game, 3);
    press(game, 1);
    // Found: the tries begin anew.
    press(game, 0);
    press(game, 0);
    pass(3000);
    expect([game.at, game.phase]).toEqual([2, 'turn']);
    press(game, 0);
    pass(2600);
    expect(game.phase).toBe('demo');
    pass(6000);
    expect([game.at, game.phase]).toEqual([2, 'turn']);
  });
  it('can try a bend again at once', () => {
    const { game } = start({ ...on, answer: 'guitar' }, 1);
    for (const i of [4, 5, 6]) heard(game, notes[i].midi);
    pass(2800);
    expect([game.at, game.phase]).toEqual([6, 'turn']);
    heard(game, notes[6].midi);
    game.watch(notes[6].midi + 2);
    expect(game.at).toBe(7);
  });
  it('runs to the end in time, tells what was missing and starts over', () => {
    const { game } = start({ ...on, mode: 'beat' });
    const begin = performance.now();
    game.play();
    for (const i of [0, 2, 3]) {
      until(begin, i);
      game.press(null);
      expect(game.at).toBe(i + 1);
    }
    expect([...game.missed]).toEqual([1]);
    expect(game.labelOf(1)).toMatch(/!$/);
    pass(600);
    expect([game.phase, game.message.text]).toEqual(['clear', 'Missing: note 2. Once more.']);
    pass(1800);
    expect([game.at, game.running, game.missed.has(1)]).toEqual([0, true, true]);
  });
  it('goes on over a bend that did not come', () => {
    const { game } = start({ ...on, mode: 'beat' }, 1);
    const begin = performance.now();
    game.play();
    for (const i of [4, 5, 6]) {
      until(begin, i, 1);
      game.press(null, 100);
      if (i < 6) game.release();
    }
    until(begin, 7, 1);
    game.press(null);
    expect([game.at, game.phase, [...game.missed]]).toEqual([8, 'clear', [6]]);
  });
  it('listens after passes that failed, and lets one in four go when loose', () => {
    const { game } = start({ ...on, mode: 'beat', autoListen: 1 });
    game.play();
    pass(7500);
    expect(game.phase).toBe('demo');
    const other = start({ ...on, mode: 'beat', accuracy: 'loose' }).game;
    const begin = performance.now();
    other.play();
    for (const i of [0, 1, 2]) {
      until(begin, i);
      other.press(null);
    }
    pass(1500);
    expect(other.message.text).toBe('Piece 1 done!');
  });
});

it('marks damped strokes the way tablature does', () => {
  const game = { notes: [{ ...notes[0], palm: true }, notes[1]] } as unknown as RockerGame;
  expect([0, 1].map((i) => RockerGame.prototype.markOf.call(game, i))).toEqual(['P.M.', '']);
});
describe('the same helps as in the flight', () => {
  it('shows the string first, then the fret', () => {
    const { game } = start();
    press(game, 0);
    game.showHint();
    expect([game.shownString, game.shown]).toEqual([2, false]);
    game.showHint();
    expect(game.shown).toBe(true);
  });
  it('gets faster by itself until the piece is learned', () => {
    const { game } = start({ mode: 'beat', tempo: 'auto', back: 'none' });
    game.play();
    for (const tempo of [60, 70, 80]) {
      expect([game.tempo, game.learned.size]).toEqual([tempo, 0]);
      for (const i of [0, 1, 2, 3]) {
        pass(game.due(performance.now())! * 1000);
        press(game, i);
      }
      pass(1000);
      expect(game.phase).toBe('clear');
      if (tempo < 80) {
        expect(game.message.text).toBe(`Clean, now ${tempo + 10} %`);
        pass(2100);
      }
    }
    expect([...game.learned]).toEqual([0]);
    pass(1600);
    expect([game.piece, game.tempo]).toEqual([1, 60]);
  });
});
