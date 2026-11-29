import { describe, expect, it } from 'vitest';
import { parseLyrics, parseMelody, serializeLyrics } from './lyrics';
import { decodeSongFile, looksLikeUltraStar, parseUltraStar } from './ultrastar';

// 120 UltraStar BPM: one beat is 60 / (120 * 4) = 0.125 s; GAP 1000 ms.
const SONG = `#TITLE:Beispielsong
#ARTIST:Unsere Band
#BPM:120
#GAP:1000
: 0 2 5 Wir
: 2 2 7  fah
: 4 4 7 ren
* 8 4 9  heim
- 14
: 16 4 4 Lang
: 20 2 2 ~
F 24 2 0  ja
E`;

describe('UltraStar import', () => {
  it('recognises song files', () => {
    expect(looksLikeUltraStar(SONG)).toBe(true);
    expect(looksLikeUltraStar('[00:01.00]Hallo')).toBe(false);
  });

  it('builds lines with word markers, line ends and the melody', () => {
    const song = parseUltraStar(SONG);
    expect(song).toMatchObject({ title: 'Beispielsong', artist: 'Unsere Band', voices: 1 });
    expect(song.lines).toHaveLength(2);
    expect(song.lines[0].words).toEqual([
      { text: 'Wir', time: 1 },
      { text: 'fahren', time: 1.25 },
      { text: 'heim', time: 2 },
    ]);
    expect(song.lines[0]).toMatchObject({ time: 1, end: 2.5 });
    expect(song.lines[1].words.map((w) => w.text)).toEqual(['Lang', 'ja']);
    expect(song.lines[1].end).toBe(4.25);
    // Freestyle notes have no pitch; pitch 0 is middle C.
    expect(song.melody).toHaveLength(6);
    expect(song.melody[0]).toEqual({ time: 1, duration: 0.25, pitch: 65 });
    expect(song.melody[3].pitch).toBe(69);
  });

  it('survives the trip through LRC with melody and voices', () => {
    const duet = parseUltraStar('#BPM:60\nP1\n: 0 4 0 Eins\n- 6\nP2\n: 8 4 2 Zwei\nE');
    expect(duet.voices).toBe(2);
    const text = serializeLyrics(duet.lines, duet.melody);
    expect(text).toBe(
      '[melody:0/100/60 2:200/100/62]\n[00:00.00]<00:00.00>Eins <00:01.00>\n[00:02.00]P2: <00:02.00>Zwei <00:03.00>',
    );
    const lines = parseLyrics(text);
    expect(lines.map((l) => l.voice ?? 1)).toEqual([1, 2]);
    expect(lines[1].words[0].text).toBe('Zwei');
    expect(parseMelody(text)).toEqual(duet.melody);
    expect(serializeLyrics(lines, parseMelody(text))).toBe(text);
  });

  it('ends words at trailing spaces, as many files write them', () => {
    const song = parseUltraStar(
      '#BPM:60\r\n: 0 1 0 Wir \r\n: 1 1 0 fah\r\n: 2 1 0 ren \r\n: 3 1 0 heim\r\n: 4 1 0  \r\n: 5 1 0 jetzt\r\nE',
    );
    expect(song.lines[0].words.map((w) => w.text)).toEqual(['Wir', 'fahren', 'heim', 'jetzt']);
    expect(song.lines[0].words.map((w) => w.time)).toEqual([0, 0.25, 0.75, 1.25]);
  });

  it('reads relative beats and Windows encoded files', () => {
    const song = parseUltraStar('#BPM:60\n#RELATIVE:yes\n: 0 4 0 a\n- 8 8\n: 0 4 0 b\nE');
    expect(song.lines.map((l) => l.time)).toEqual([0, 2]);
    expect(decodeSongFile(new Uint8Array([0x48, 0xe4, 0x6c]).buffer)).toBe('Häl');
  });
});
