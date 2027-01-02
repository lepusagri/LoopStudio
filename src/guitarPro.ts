import { t as translate } from './i18n';
import type { model } from '@coderline/alphatab';
import type { Note, NoteTechnique, NoteTrack } from './music';

/**
 * How the string is pulled over the whole note, tied notes included: held there, bent further or
 * let down again. Guitar Pro counts in quarter tones and sixtieths of each written note.
 */
function bendCurve(first: model.Note): [number, number][] {
  const parts = [first];
  for (let note = first.tieDestination; note && parts.length < 64; note = note.tieDestination)
    parts.push(note);
  if (!parts.some((note) => note.hasBend && note.bendPoints?.length)) return [];
  const lengths = parts.map((note) => Math.max(1, note.beat.playbackDuration)),
    total = lengths.reduce((sum, length) => sum + length, 0);
  const curve: [number, number][] = [];
  let start = 0,
    held = 0;
  parts.forEach((note, i) => {
    const points = note.hasBend && note.bendPoints?.length ? note.bendPoints : null;
    if (points)
      for (const { offset, value } of points)
        curve.push([(start + (offset / 60) * lengths[i]) / total, (held = value / 2)]);
    else curve.push([start / total, held], [(start + lengths[i]) / total, held]);
    start += lengths[i];
  });
  return curve;
}

/**
 * The frets a note slides to until the next stroke, over tied notes too. A legato slide plays on
 * through its target, which may slide again; a shift slide ends where its target is struck.
 * `end`: of the written note, `start` and `long`: of the sounding one (ticks).
 */
function slidesFrom(first: model.Note, end: number, start: number, long: number): [number, number][] {
  const stops: [number, number][] = [];
  for (let note: model.Note | null = first, i = 0; note && i < 64; i++) {
    if (note !== first) end += note.beat.playbackDuration;
    const shifts: boolean = note.slideOutType === 1,
      target: model.Note | null = shifts || note.slideOutType === 2 ? note.slideTarget : null;
    if (target) stops.push([target.fret, Math.min(1, (end - start) / long)]);
    note = shifts && target ? null : (target ?? note.tieDestination);
  }
  return stops;
}

/** The one technique shown on a note; the most telling comes first. */
function techniqueOf(note: model.Note, slides: [number, number][]): NoteTechnique | undefined {
  if (note.isDead) return { kind: 'mute' };
  const curve = bendCurve(note);
  if (curve.length) return { kind: 'bend', curve };
  // Shift and legato slides lead to the next note; the others just slide off.
  if (slides.length) {
    const [[to, at], ...on] = slides;
    return { kind: 'slide', to, at, ...(on.length ? { on } : {}) };
  }
  if (note.hammerPullOrigin) return { kind: note.fret > note.hammerPullOrigin.fret ? 'hammer' : 'pull' };
  if (note.vibrato || note.beat.vibrato) return { kind: 'vibrato' };
  if (note.isPalmMute) return { kind: 'palm' };
  return undefined;
}

// alphaTab unfolds repeats and applies tempo changes and sounding-pitch transposition.
// Capture its playback events directly so primary/secondary MIDI channels stay one GP track.
export async function parseGuitarPro(
  buffer: ArrayBuffer,
  options: { allowEmpty?: boolean; techniques?: boolean } = {},
) {
  const { importer, midi, Settings } = await import('@coderline/alphatab');
  const settings = new Settings();
  const score = importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(buffer), settings);
  const file = new midi.MidiFile();
  const handler = new midi.AlphaSynthMidiFileHandler(file, true);
  const events: { track: number; start: number; end: number; midi: number; velocity: number }[] = [];
  const tempos = new Map<number, number>([[0, score.tempo || 120]]);
  let endTick = 0;
  handler.addNote = (track, start, length, key, velocity, channel) => {
    if (channel === 9 || length <= 0) return;
    if (events.length >= 200000) throw new Error(translate('At most 200,000 notes per file.'));
    events.push({ track, start, end: start + length, midi: key, velocity: velocity / 127 });
    endTick = Math.max(endTick, start + length);
  };
  handler.addTempo = (tick, tempo) => {
    if (tempo > 0) tempos.set(tick, tempo);
  };
  handler.finishTrack = (_track, tick) => {
    endTick = Math.max(endTick, tick);
  };
  const generator = new midi.MidiFileGenerator(score, settings, handler);
  generator.applyTranspositionPitches = true;
  generator.generate();
  type Candidate = {
    start: number;
    end: number;
    position: NonNullable<Note['position']>;
    id: string;
    note: model.Note;
  };
  const candidates = new Map<string, Candidate[]>();
  /** Chord names written above beats (first one per tick, any track). */
  const written = new Map<number, string>();
  for (const bar of generator.tickLookup.masterBars) {
    const seen = new Map<string, Candidate>();
    for (let slice = bar.firstBeat; slice; slice = slice.nextBeat) {
      for (const item of slice.highlightedBeats) {
        const beat = item.beat,
          staff = beat.voice.bar.staff;
        const start = bar.start + item.playbackStart;
        const chord = beat.chord?.name?.trim();
        if (chord && !written.has(start)) written.set(start, chord);
        for (const note of beat.notes) {
          const id = `${start}:${note.id}`;
          const previous = seen.get(id);
          if (previous) {
            previous.end = Math.max(previous.end, bar.start + slice.end);
            continue;
          }
          if (!note.isStringed || note.isTieDestination || note.fret < 0) continue;
          const key = `${staff.track.index}:${note.calculateRealValue(true, true)}`;
          const list = candidates.get(key) || [];
          list.push({
            start,
            end: bar.start + slice.end,
            id,
            note,
            position: {
              string: staff.tuning.length - note.string,
              fret: note.fret,
              tuning: [...staff.tuning],
              capo: staff.capo,
              voice: staff.index + 1,
              source: 'guitar-pro',
            },
          });
          seen.set(id, list[list.length - 1]);
          candidates.set(key, list);
        }
      }
    }
  }
  for (const list of candidates.values()) list.sort((a, b) => a.start - b.start);
  const used = new Set<string>();
  function source(event: (typeof events)[number]) {
    const list = candidates.get(`${event.track}:${event.midi}`) || [];
    // Binary search the latest beat onset; exact unisons consume distinct source notes.
    let lo = 0,
      hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (list[mid].start <= event.start) lo = mid + 1;
      else hi = mid;
    }
    const latest = list[lo - 1]?.start;
    for (let i = lo - 1; i >= 0 && list[i].start === latest; i--) {
      const candidate = list[i],
        key = `${candidate.id}:${event.start}`;
      if (event.start < candidate.end && !used.has(key)) {
        used.add(key);
        return candidate;
      }
    }
    return undefined;
  }
  const segments = [...tempos].sort((a, b) => a[0] - b[0]).map(([tick, bpm]) => ({ tick, bpm, seconds: 0 }));
  for (let i = 1; i < segments.length; i++) {
    const previous = segments[i - 1];
    segments[i].seconds =
      previous.seconds + (((segments[i].tick - previous.tick) / file.division) * 60) / previous.bpm;
  }
  const seconds = (tick: number) => {
    let lo = 0,
      hi = segments.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (segments[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    const s = segments[lo];
    return s.seconds + (((tick - s.tick) / file.division) * 60) / s.bpm;
  };
  const notes: Note[] = events
    .map((e) => {
      const written = source(e);
      const technique =
        options.techniques && written
          ? techniqueOf(written.note, slidesFrom(written.note, written.end, e.start, e.end - e.start))
          : undefined;
      const harmonic =
        options.techniques && written
          ? written.note.realValue - written.note.calculateRealValue(true, false)
          : 0;
      return {
        midi: e.midi,
        track: e.track,
        time: seconds(e.start),
        duration: seconds(e.end) - seconds(e.start),
        velocity: e.velocity,
        position: written?.position,
        ...(technique ? { technique } : {}),
        ...(harmonic ? { harmonic } : {}),
      };
    })
    .sort((a, b) => a.time - b.time);
  // Played bars in playback order (repeats unfolded), for sync anchors by bar number.
  const bars = generator.tickLookup.masterBars.map((bar) => ({
    time: seconds(bar.start),
    bar: bar.masterBar.index + 1,
  }));
  // Guitar Pro 8 stores sync points for its audio track: score position ↔ audio time.
  const pointCount = score.masterBars.reduce((sum, bar) => sum + (bar.syncPoints?.length ?? 0), 0);
  const syncPoints = pointCount
    ? midi.MidiFileGenerator.generateSyncPoints(score)
        .slice(0, pointCount)
        .map((point) => ({ score: seconds(point.synthTick), media: point.syncTime / 1000 }))
        .filter((point) => Number.isFinite(point.score) && Number.isFinite(point.media) && point.media >= 0)
    : [];
  const tracks: NoteTrack[] = score.tracks.map((t) => ({
    id: t.index,
    name: t.name || translate('Track {n}', { n: t.index + 1 }),
    count: notes.filter((n) => n.track === t.index).length,
    program: t.playbackInfo?.program,
    percussion: t.staves.some((staff) => staff.isPercussion),
  }));
  if (!notes.length && !options.allowEmpty)
    throw new Error(translate('This Guitar Pro file contains no playable tracks.'));
  return {
    notes,
    tracks,
    duration: seconds(endTick),
    bpm: score.tempo,
    barCount: generator.tickLookup.masterBars.length,
    bars,
    ...(syncPoints.length ? { gpSyncPoints: syncPoints } : {}),
    ...(written.size
      ? {
          chords: [...written]
            .sort((a, b) => a[0] - b[0])
            .map(([tick, name]) => ({ time: seconds(tick), name })),
        }
      : {}),
    meter: {
      numerator: score.masterBars[0]?.timeSignatureNumerator ?? 4,
      denominator: score.masterBars[0]?.timeSignatureDenominator ?? 4,
    },
    variableTiming:
      new Set(tempos.values()).size > 1 ||
      score.masterBars.some(
        (b) =>
          b.timeSignatureNumerator !== score.masterBars[0].timeSignatureNumerator ||
          b.timeSignatureDenominator !== score.masterBars[0].timeSignatureDenominator,
      ),
  };
}

/** The section names written in the file ("Verse", "Solo"), by written bar number from 1. */
export async function guitarProSections(buffer: ArrayBuffer): Promise<Map<number, string>> {
  const { importer, Settings } = await import('@coderline/alphatab');
  const score = importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(buffer), new Settings());
  const names = new Map<number, string>();
  for (const bar of score.masterBars) {
    const name = bar.section?.text?.trim() || bar.section?.marker?.trim();
    if (name) names.set(bar.index + 1, name);
  }
  return names;
}
