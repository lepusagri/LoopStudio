import { mediaTimeAt, scoreTimeAt, type ScoreSync } from './scoreSync';

/**
 * MIDI tracks that play with a song and go to external devices only (an FM3, an e-drum module,
 * a keyboard); nothing of it sounds in LoopStudio itself. Kept in the project's session, so the
 * band session, export and the home sync take it along; imported from and exported to standard
 * MIDI files.
 *
 * Events lie on ticks of the file's own tempo map. File time 0 sits at `start` in the recording
 * and runs at `rate` (file seconds per recording second); with `followScore` the times follow
 * the score's sync with the recording instead (bar anchors), for files made from the same score.
 */
export type MidiEvent =
  /** Program change; `p` is the byte (0 = program 1, as most devices show it). */
  | { k: 'pc'; t: number; p: number; l?: string }
  /** Control change: controller `n`, value `v`. */
  | { k: 'cc'; t: number; n: number; v: number; l?: string }
  /** Note `n` with velocity `v` (1–127) for `d` ticks. */
  | { k: 'note'; t: number; n: number; v: number; d: number; l?: string };
export type MidiTrack = {
  id: string;
  name: string;
  /** Name of the output, e.g. “FM3”; every device maps it to one of its MIDI ports. */
  output: string;
  /** 1 to 16. */
  channel: number;
  mute?: boolean;
  solo?: boolean;
  /** Sorted by tick. */
  events: MidiEvent[];
};
export type MidiSong = {
  version: 1;
  /** Ticks per quarter note. */
  ppq: number;
  /** Tempo changes, sorted, the first at tick 0. */
  tempos: { t: number; bpm: number }[];
  /** Time signatures, sorted, the first at tick 0. */
  meters: { t: number; n: number; d: number }[];
  /** Recording time of file time 0, in seconds. */
  start: number;
  /** File seconds per recording second. */
  rate: number;
  /** Follow the score's sync with the recording (when the project has one). */
  followScore?: boolean;
  tracks: MidiTrack[];
  /** Scene changes of the guitar sound, sorted; they live here to share the tempo map. */
  scenes?: SceneMark[];
};
/**
 * A place in the song where the guitar sound changes: preset `preset` (its id; none: the one in
 * effect there) in scene `scene` (1 to 8). Nothing of it goes out by MIDI.
 */
export type SceneMark = { t: number; scene: number; preset?: string };

/** Most scene marks in one song. */
export const MAX_SCENE_MARKS = 1000;

/** Valid scene marks, sorted by tick; of two on one tick the later one counts. */
export function normalizeSceneMarks(value: unknown): SceneMark[] {
  const list = (Array.isArray(value) ? value.slice(0, MAX_SCENE_MARKS) : [])
    .map((raw): SceneMark | null => {
      const m = (raw ?? {}) as Record<string, unknown>;
      const t = int(m.t, 0, 2 ** 31);
      const scene = int(m.scene, 1, 8);
      if (t === null || scene === null) return null;
      const preset = typeof m.preset === 'string' && m.preset ? m.preset.slice(0, 100) : undefined;
      return preset ? { t, scene, preset } : { t, scene };
    })
    .filter((m): m is SceneMark => !!m)
    .sort((a, b) => a.t - b.t);
  const out: SceneMark[] = [];
  for (const mark of list) {
    if (out.length && out[out.length - 1].t === mark.t) out[out.length - 1] = mark;
    else out.push(mark);
  }
  return out;
}

/** Whether a song holds anything worth keeping: tracks or scene marks. */
export function midiSongUsed(song: MidiSong | null | undefined): song is MidiSong {
  return !!song && (song.tracks.length > 0 || !!song.scenes?.length);
}

export const MAX_EVENTS = 100000;

export function emptyMidiSong(bpm?: number | null, beatsPerBar = 4, beatUnit = 4): MidiSong {
  return {
    version: 1,
    ppq: 480,
    tempos: [{ t: 0, bpm: bpm && bpm >= 20 && bpm <= 400 ? bpm : 120 }],
    meters: [{ t: 0, n: beatsPerBar, d: beatUnit }],
    start: 0,
    rate: 1,
    tracks: [],
  };
}

const int = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : null;
const num = (value: unknown, min: number, max: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : null;
const label = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 80) : undefined);

function normalizeEvent(value: unknown): MidiEvent | null {
  const e = (value ?? {}) as Record<string, unknown>;
  const t = int(e.t, 0, 2 ** 31);
  if (t === null) return null;
  const l = label(e.l);
  const extra = l ? { l } : {};
  if (e.k === 'pc') {
    const p = int(e.p, 0, 127);
    return p === null ? null : { k: 'pc', t, p, ...extra };
  }
  if (e.k === 'cc') {
    const n = int(e.n, 0, 127),
      v = int(e.v, 0, 127);
    return n === null || v === null ? null : { k: 'cc', t, n, v, ...extra };
  }
  if (e.k === 'note') {
    const n = int(e.n, 0, 127),
      v = int(e.v, 1, 127),
      d = int(e.d, 1, 2 ** 31);
    return n === null || v === null || d === null ? null : { k: 'note', t, n, v, d, ...extra };
  }
  return null;
}

/** A valid song from stored data, or null when there is none. */
export function normalizeMidiSong(value: unknown): MidiSong | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<MidiSong>;
  const ppq = int(raw.ppq, 24, 32767) ?? 480;
  const tempos = (Array.isArray(raw.tempos) ? raw.tempos : [])
    .map((x) => ({ t: int(x?.t, 0, 2 ** 31), bpm: num(x?.bpm, 10, 1000) }))
    .filter((x): x is { t: number; bpm: number } => x.t !== null && x.bpm !== null)
    .sort((a, b) => a.t - b.t);
  if (!tempos.length || tempos[0].t !== 0) tempos.unshift({ t: 0, bpm: tempos[0]?.bpm ?? 120 });
  const meters = (Array.isArray(raw.meters) ? raw.meters : [])
    .map((x) => ({ t: int(x?.t, 0, 2 ** 31), n: int(x?.n, 1, 32), d: int(x?.d, 1, 32) }))
    .filter((x): x is { t: number; n: number; d: number } => x.t !== null && x.n !== null && x.d !== null)
    .sort((a, b) => a.t - b.t);
  if (!meters.length || meters[0].t !== 0)
    meters.unshift({ t: 0, n: meters[0]?.n ?? 4, d: meters[0]?.d ?? 4 });
  const scenes = normalizeSceneMarks(raw.scenes);
  const tracks: MidiTrack[] = [];
  let total = 0;
  for (const item of Array.isArray(raw.tracks) ? raw.tracks.slice(0, 64) : []) {
    const events = (Array.isArray(item?.events) ? item.events : [])
      .map(normalizeEvent)
      .filter((e): e is MidiEvent => !!e)
      .slice(0, Math.max(0, MAX_EVENTS - total))
      .sort((a, b) => a.t - b.t);
    total += events.length;
    tracks.push({
      id: typeof item?.id === 'string' && item.id ? item.id.slice(0, 100) : newTrackId(),
      name: typeof item?.name === 'string' ? item.name.slice(0, 80) : 'MIDI',
      output: typeof item?.output === 'string' ? item.output.slice(0, 80) : '',
      channel: int(item?.channel, 1, 16) ?? 1,
      ...(item?.mute ? { mute: true } : {}),
      ...(item?.solo ? { solo: true } : {}),
      events,
    });
  }
  return {
    version: 1,
    ppq,
    tempos,
    meters,
    start: num(raw.start, -86400, 86400) ?? 0,
    rate: num(raw.rate, 0.25, 4) ?? 1,
    ...(raw.followScore ? { followScore: true } : {}),
    tracks,
    ...(scenes.length ? { scenes } : {}),
  };
}

export function newTrackId() {
  return Math.random().toString(36).slice(2, 10);
}

// ---------- time ----------

/** File seconds at a tick, through the tempo map. */
export function secondsAtTick(song: Pick<MidiSong, 'ppq' | 'tempos'>, tick: number): number {
  let seconds = 0;
  for (let i = 0; i < song.tempos.length; i++) {
    const tempo = song.tempos[i],
      next = song.tempos[i + 1];
    const end = next && next.t < tick ? next.t : tick;
    if (end <= tempo.t) break;
    seconds += ((end - tempo.t) / song.ppq) * (60 / tempo.bpm);
    if (!next || next.t >= tick) break;
  }
  return seconds;
}

/** Tick at file seconds (rounded), through the tempo map. */
export function tickAtSeconds(song: Pick<MidiSong, 'ppq' | 'tempos'>, seconds: number): number {
  let at = 0;
  for (let i = 0; i < song.tempos.length; i++) {
    const tempo = song.tempos[i],
      next = song.tempos[i + 1];
    const length = next ? ((next.t - tempo.t) / song.ppq) * (60 / tempo.bpm) : Infinity;
    if (seconds <= at + length)
      return Math.max(0, Math.round(tempo.t + ((seconds - at) * song.ppq * tempo.bpm) / 60));
    at += length;
  }
  return 0;
}

const ticksPerBar = (ppq: number, meter: { n: number; d: number }) => (ppq * 4 * meter.n) / meter.d;

/** Bar (from 1) and beat (from 1, with fraction) of a tick. */
export function barBeatAt(
  song: Pick<MidiSong, 'ppq' | 'meters'>,
  tick: number,
): { bar: number; beat: number } {
  let bar = 1;
  for (let i = 0; i < song.meters.length; i++) {
    const meter = song.meters[i],
      next = song.meters[i + 1],
      per = ticksPerBar(song.ppq, meter);
    if (!next || tick < next.t) {
      const into = tick - meter.t;
      const whole = Math.floor(into / per);
      const beat = 1 + ((into - whole * per) / per) * meter.n;
      return { bar: bar + whole, beat };
    }
    bar += Math.ceil((next.t - meter.t) / per);
  }
  return { bar: 1, beat: 1 };
}

/** Tick of a bar and beat (both from 1). */
export function tickAtBar(song: Pick<MidiSong, 'ppq' | 'meters'>, bar: number, beat = 1): number {
  let first = 1;
  for (let i = 0; i < song.meters.length; i++) {
    const meter = song.meters[i],
      next = song.meters[i + 1],
      per = ticksPerBar(song.ppq, meter);
    const bars = next ? Math.ceil((next.t - meter.t) / per) : Infinity;
    if (bar < first + bars) return Math.round(meter.t + (bar - first) * per + ((beat - 1) * per) / meter.n);
    first += bars;
  }
  return 0;
}

export function formatBarBeat(song: Pick<MidiSong, 'ppq' | 'meters'>, tick: number): string {
  const { bar, beat } = barBeatAt(song, tick);
  const whole = Math.floor(beat + 1e-6);
  const rest = beat - whole;
  return rest > 0.01 ? `${bar}.${whole}.${Math.round(rest * 100)}` : `${bar}.${whole}`;
}

/** Reads “13”, “13.3” or “13.3.50” (bar, beat, hundredths of a beat). */
export function parseBarBeat(song: Pick<MidiSong, 'ppq' | 'meters'>, text: string): number | null {
  const match = /^\s*(\d+)(?:[.,:](\d+)(?:[.,:](\d+))?)?\s*$/.exec(text);
  if (!match) return null;
  const bar = Number(match[1]),
    beat = match[2] ? Number(match[2]) : 1,
    part = match[3] ? Number(match[3]) / 100 : 0;
  if (bar < 1 || beat < 1 || part >= 1) return null;
  return tickAtBar(song, bar, beat + part);
}

export type SongMapping = { song: MidiSong; sync?: ScoreSync | null };
const follows = ({ song, sync }: SongMapping) => !!song.followScore && !!sync;

/** Recording time of a tick. */
export function mediaAtTick(mapping: SongMapping, tick: number): number {
  const seconds = secondsAtTick(mapping.song, tick);
  return follows(mapping)
    ? mediaTimeAt(mapping.sync!, seconds)
    : mapping.song.start + seconds / mapping.song.rate;
}

/** Tick at a recording time (rounded; never below 0). */
export function tickAtMedia(mapping: SongMapping, media: number): number {
  const seconds = follows(mapping)
    ? scoreTimeAt(mapping.sync!, media)
    : (media - mapping.song.start) * mapping.song.rate;
  return seconds <= 0 ? 0 : tickAtSeconds(mapping.song, seconds);
}

/** Snaps a tick to the nearest grid step (e.g. ppq for quarter notes). */
export function snapTick(tick: number, step: number) {
  return step > 0 ? Math.max(0, Math.round(tick / step) * step) : tick;
}

// ---------- editing ----------

/** Events of one track grouped by tick: what the event list shows as one row. */
export type EventGroup = { t: number; label: string; events: MidiEvent[] };
export function groupEvents(track: MidiTrack): EventGroup[] {
  const groups: EventGroup[] = [];
  for (const event of track.events) {
    const last = groups[groups.length - 1];
    if (last && last.t === event.t) {
      last.events.push(event);
      if (!last.label && event.l) last.label = event.l;
    } else groups.push({ t: event.t, label: event.l ?? '', events: [event] });
  }
  return groups;
}

/** Replaces the events at one tick (all of them) with others, keeping the order by tick. */
export function replaceGroup(track: MidiTrack, tick: number, events: MidiEvent[]): MidiTrack {
  const rest = track.events.filter((e) => e.t !== tick);
  return { ...track, events: [...rest, ...events].sort((a, b) => a.t - b.t) };
}

/** Short text of an event, e.g. “PC 13”, “CC 34 = 1”, “D3 100”. */
export function describeEvent(event: MidiEvent, noteName: (n: number) => string): string {
  if (event.k === 'pc') return `PC ${event.p + 1}`;
  if (event.k === 'cc') return `CC ${event.n} = ${event.v}`;
  return `${noteName(event.n)} ${event.v}`;
}

// ---------- playback ----------

export type MidiBytes = number[];
/** One message at a recording time. `key` names what it sets, for catching up after a jump. */
export type TimedMessage = {
  time: number;
  track: number;
  bytes: MidiBytes;
  /** `pc`, `cc:<n>`, `on` or `off`. */
  kind: string;
};

export function messageBytes(event: MidiEvent, channel: number): MidiBytes[] {
  const ch = (channel - 1) & 15;
  if (event.k === 'pc') return [[0xc0 | ch, event.p]];
  if (event.k === 'cc') return [[0xb0 | ch, event.n, event.v]];
  return [[0x90 | ch, event.n, event.v]];
}

/** Tracks that play: the solo tracks if any, else all tracks that are not muted. */
export function playingTracks(song: MidiSong): boolean[] {
  const solo = song.tracks.some((t) => t.solo);
  return song.tracks.map((t) => (solo ? !!t.solo : !t.mute));
}

/** Every message of the playing tracks on the recording's time line, sorted (offs before ons). */
export function timeline(mapping: SongMapping): TimedMessage[] {
  const list: TimedMessage[] = [];
  const active = playingTracks(mapping.song);
  const timeOf = createTimeCache(mapping);
  mapping.song.tracks.forEach((track, index) => {
    if (!active[index]) return;
    const ch = (track.channel - 1) & 15;
    for (const event of track.events) {
      const time = timeOf(event.t);
      if (event.k === 'note') {
        list.push({ time, track: index, bytes: [0x90 | ch, event.n, event.v], kind: 'on' });
        list.push({
          time: timeOf(event.t + event.d),
          track: index,
          bytes: [0x80 | ch, event.n, 0],
          kind: 'off',
        });
      } else
        list.push({
          time,
          track: index,
          bytes: messageBytes(event, track.channel)[0],
          kind: event.k === 'pc' ? 'pc' : `cc:${event.n}`,
        });
    }
  });
  const order = (m: TimedMessage) => (m.kind === 'off' ? 0 : m.kind === 'on' ? 2 : 1);
  return list.sort((a, b) => a.time - b.time || order(a) - order(b));
}

function createTimeCache(mapping: SongMapping) {
  const cache = new Map<number, number>();
  return (tick: number) => {
    let value = cache.get(tick);
    if (value === undefined) {
      value = mediaAtTick(mapping, tick);
      cache.set(tick, value);
    }
    return value;
  };
}

/** First index with `time > value` (binary search). */
export function indexAfter(list: TimedMessage[], value: number): number {
  let lo = 0,
    hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].time <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Program and controller values in effect at a time (messages at or before it), per track. */
export function stateAt(list: TimedMessage[], time: number): TimedMessage[] {
  const last = new Map<string, TimedMessage>();
  const end = indexAfter(list, time);
  for (let i = 0; i < end; i++) {
    const m = list[i];
    if (m.kind === 'pc' || m.kind.startsWith('cc:')) last.set(`${m.track}|${m.kind}`, m);
  }
  // Program first: many devices reset controllers when a preset loads.
  return [...last.values()].sort(
    (a, b) => (a.kind === 'pc' ? 0 : 1) - (b.kind === 'pc' ? 0 : 1) || a.time - b.time,
  );
}

export type MidiSink = (track: number, messages: MidiBytes[]) => void;

/**
 * Sends the messages that playback passes. Call `update` often (every few milliseconds) with the
 * recording time and whether it plays. A jump (seek, loop wrap, start) ends sounding notes and,
 * with `chase`, sends the program and controller values in effect at the new place, skipping
 * those the device already has.
 */
export function createMidiPlayer(sink: MidiSink) {
  let list: TimedMessage[] = [];
  let previous: number | null = null;
  let playing = false;
  /** Notes that sound: `${track}|${status}|${note}`. */
  const sounding = new Map<string, MidiBytes>();
  /** Last value sent per track and kind (`pc`, `cc:<n>`). */
  const sent = new Map<string, number>();

  function flush(byTrack: Map<number, MidiBytes[]>) {
    for (const [track, messages] of byTrack) if (messages.length) sink(track, messages);
  }
  function push(byTrack: Map<number, MidiBytes[]>, track: number, bytes: MidiBytes) {
    const messages = byTrack.get(track) ?? [];
    messages.push(bytes);
    byTrack.set(track, messages);
  }
  function remember(m: TimedMessage) {
    if (m.kind === 'on')
      sounding.set(`${m.track}|${m.bytes[0] & 15}|${m.bytes[1]}`, [0x80 | (m.bytes[0] & 15), m.bytes[1], 0]);
    else if (m.kind === 'off') sounding.delete(`${m.track}|${m.bytes[0] & 15}|${m.bytes[1]}`);
    else sent.set(`${m.track}|${m.kind}`, m.bytes[m.bytes.length - 1]);
  }
  function release(byTrack: Map<number, MidiBytes[]>) {
    for (const [key, bytes] of sounding) push(byTrack, Number(key.split('|')[0]), bytes);
    sounding.clear();
  }

  return {
    /** New messages (song or tracks changed); `fresh` forgets what the devices have. */
    load(next: TimedMessage[], fresh = false) {
      const byTrack = new Map<number, MidiBytes[]>();
      release(byTrack);
      flush(byTrack);
      list = next;
      if (fresh) sent.clear();
      // Catch up at the current place with the new messages.
      previous = null;
    },
    update(time: number, isPlaying: boolean, chase = true) {
      const byTrack = new Map<number, MidiBytes[]>();
      if (!isPlaying) {
        if (playing) release(byTrack);
        playing = false;
        previous = null;
        flush(byTrack);
        return;
      }
      const jumped = !playing || previous === null || time < previous - 0.001 || time - previous > 1;
      playing = true;
      if (jumped) {
        release(byTrack);
        const from = time - 1e-6;
        if (chase)
          for (const m of stateAt(list, from)) {
            if (sent.get(`${m.track}|${m.kind}`) === m.bytes[m.bytes.length - 1]) continue;
            push(byTrack, m.track, m.bytes);
            remember(m);
          }
        previous = from;
      }
      const prev = previous!;
      if (time > prev) {
        for (let i = indexAfter(list, prev); i < list.length && list[i].time <= time; i++) {
          const m = list[i];
          // An off whose note did not start here (e.g. after a jump) is not needed.
          if (m.kind === 'off' && !sounding.has(`${m.track}|${m.bytes[0] & 15}|${m.bytes[1]}`)) continue;
          push(byTrack, m.track, m.bytes);
          remember(m);
        }
        previous = time;
      }
      flush(byTrack);
    },
    /** Ends sounding notes, e.g. when the song closes. */
    stop() {
      const byTrack = new Map<number, MidiBytes[]>();
      release(byTrack);
      flush(byTrack);
      playing = false;
      previous = null;
    },
  };
}

// ---------- standard MIDI files ----------

export type ImportedTrack = {
  name: string;
  channel: number;
  events: MidiEvent[];
  notes: number;
  programs: number;
  controllers: number;
  /** Other channel messages (pitch bend, aftertouch) that are not taken over. */
  skipped: number;
};
export type ImportedFile = {
  ppq: number;
  tempos: MidiSong['tempos'];
  meters: MidiSong['meters'];
  /** One entry per file track and channel that carries channel messages. */
  tracks: ImportedTrack[];
  /** Length in file seconds. */
  duration: number;
};

/** Reads a standard MIDI file (format 0 or 1). Throws on files it cannot read. */
export function readMidiFile(buffer: ArrayBuffer): ImportedFile {
  const data = new Uint8Array(buffer);
  let pos = 0;
  const u32 = () => {
    const v = (data[pos] << 24) | (data[pos + 1] << 16) | (data[pos + 2] << 8) | data[pos + 3];
    pos += 4;
    return v >>> 0;
  };
  const u16 = () => {
    const v = (data[pos] << 8) | data[pos + 1];
    pos += 2;
    return v;
  };
  const text = (start: number, length: number) =>
    new TextDecoder('latin1')
      .decode(data.subarray(start, start + length))
      .replace(/\0/g, '')
      .trim();
  if (data.length < 14 || text(0, 4) !== 'MThd') throw new Error('not a MIDI file');
  pos = 4;
  const headerLength = u32();
  const format = u16(),
    count = u16(),
    division = u16();
  if (format > 1) throw new Error('MIDI format 2 is not supported');
  if (division & 0x8000) throw new Error('SMPTE timing is not supported');
  const ppq = division || 480;
  pos = 8 + headerLength;
  const tempos: MidiSong['tempos'] = [],
    meters: MidiSong['meters'] = [];
  const tracks: ImportedTrack[] = [];
  let lastTick = 0;
  for (let n = 0; n < count && pos + 8 <= data.length; n++) {
    const id = text(pos, 4);
    pos += 4;
    const length = u32();
    const end = Math.min(data.length, pos + length);
    if (id !== 'MTrk') {
      pos = end;
      continue;
    }
    let tick = 0,
      status = 0,
      name = '',
      pendingLabel = '';
    const byChannel = new Map<number, ImportedTrack>();
    const open = new Map<string, { t: number; v: number }[]>();
    const channelTrack = (ch: number) => {
      let track = byChannel.get(ch);
      if (!track) {
        track = { name: '', channel: ch + 1, events: [], notes: 0, programs: 0, controllers: 0, skipped: 0 };
        byChannel.set(ch, track);
      }
      return track;
    };
    const varLen = () => {
      let v = 0;
      for (let i = 0; i < 4 && pos < end; i++) {
        const b = data[pos++];
        v = (v << 7) | (b & 0x7f);
        if (!(b & 0x80)) break;
      }
      return v;
    };
    const takeLabel = () => {
      const l = pendingLabel;
      pendingLabel = '';
      return l ? { l: l.slice(0, 80) } : {};
    };
    while (pos < end) {
      tick += varLen();
      const byte = data[pos];
      if (byte === 0xff) {
        const type = data[pos + 1];
        pos += 2;
        const len = varLen();
        const start = pos;
        pos += len;
        if (type === 0x2f) break;
        if (type === 0x03 && !name) name = text(start, len);
        else if (type === 0x06 || type === 0x01) pendingLabel = text(start, len);
        else if (type === 0x51 && len === 3) {
          const micro = (data[start] << 16) | (data[start + 1] << 8) | data[start + 2];
          if (micro > 0) tempos.push({ t: tick, bpm: Math.round((60000000 / micro) * 1000) / 1000 });
        } else if (type === 0x58 && len >= 2)
          meters.push({ t: tick, n: data[start], d: 2 ** data[start + 1] });
        continue;
      }
      if (byte === 0xf0 || byte === 0xf7) {
        pos++;
        pos += varLen();
        continue;
      }
      if (byte & 0x80) {
        status = byte;
        pos++;
      } else if (!status) throw new Error('broken MIDI data');
      const type = status & 0xf0,
        ch = status & 0x0f;
      const a = data[pos++] & 0x7f;
      const b = type === 0xc0 || type === 0xd0 ? 0 : data[pos++] & 0x7f;
      const track = channelTrack(ch);
      const key = `${a}`;
      if (type === 0x90 && b > 0) {
        const list = open.get(`${ch}:${key}`) ?? [];
        list.push({ t: tick, v: b });
        open.set(`${ch}:${key}`, list);
      } else if (type === 0x80 || (type === 0x90 && b === 0)) {
        const started = open.get(`${ch}:${key}`)?.shift();
        if (started) {
          track.events.push({
            k: 'note',
            t: started.t,
            n: a,
            v: started.v,
            d: Math.max(1, tick - started.t),
          });
          track.notes++;
        }
      } else if (type === 0xb0) {
        track.events.push({ k: 'cc', t: tick, n: a, v: b, ...takeLabel() });
        track.controllers++;
      } else if (type === 0xc0) {
        track.events.push({ k: 'pc', t: tick, p: a, ...takeLabel() });
        track.programs++;
      } else track.skipped++;
      lastTick = Math.max(lastTick, tick);
    }
    // Notes that never end last one beat.
    for (const [key, list] of open) {
      const [ch, note] = key.split(':').map(Number);
      for (const started of list) {
        channelTrack(ch).events.push({ k: 'note', t: started.t, n: note, v: started.v, d: ppq });
        channelTrack(ch).notes++;
      }
    }
    lastTick = Math.max(lastTick, tick);
    for (const track of byChannel.values()) {
      track.name = name || (track.channel === 10 ? 'Drums' : `MIDI ${track.channel}`);
      track.events.sort((x, y) => x.t - y.t);
      if (track.events.length || track.skipped) tracks.push(track);
    }
    pos = end;
  }
  // Same name twice (one file track on several channels): add the channel.
  const names = new Map<string, number>();
  tracks.forEach((track) => names.set(track.name, (names.get(track.name) ?? 0) + 1));
  tracks.forEach((track) => {
    if ((names.get(track.name) ?? 0) > 1) track.name = `${track.name} (${track.channel})`;
  });
  const cleanTempos = dedupe(tempos.sort((x, y) => x.t - y.t));
  if (!cleanTempos.length || cleanTempos[0].t !== 0)
    cleanTempos.unshift({ t: 0, bpm: cleanTempos[0]?.bpm ?? 120 });
  const cleanMeters = dedupe(meters.sort((x, y) => x.t - y.t));
  if (!cleanMeters.length || cleanMeters[0].t !== 0) cleanMeters.unshift({ t: 0, n: 4, d: 4 });
  return {
    ppq,
    tempos: cleanTempos,
    meters: cleanMeters,
    tracks,
    duration: secondsAtTick({ ppq, tempos: cleanTempos }, lastTick),
  };
}

/** Keeps the last entry of several at the same tick. */
function dedupe<T extends { t: number }>(list: T[]): T[] {
  const out: T[] = [];
  for (const item of list) {
    if (out.length && out[out.length - 1].t === item.t) out[out.length - 1] = item;
    else out.push(item);
  }
  return out;
}

/** Takes chosen tracks of a file into a song (replacing its tracks, or adding to them). */
export function songFromFile(
  file: ImportedFile,
  chosen: { index: number; output: string }[],
  base: MidiSong | null,
  replace: boolean,
): MidiSong {
  const tracks: MidiTrack[] = chosen.map(({ index, output }) => {
    const source = file.tracks[index];
    return { id: newTrackId(), name: source.name, output, channel: source.channel, events: source.events };
  });
  if (!base || replace || !base.tracks.length) {
    // Scene marks keep their place in the recording on the file's tick grid.
    const scenes = (base?.scenes ?? []).map((m) => ({
      ...m,
      t: tickAtSeconds(file, secondsAtTick(base!, m.t)),
    }));
    return {
      version: 1,
      ppq: file.ppq,
      tempos: file.tempos,
      meters: file.meters,
      start: base?.start ?? 0,
      rate: base?.rate ?? 1,
      ...(base?.followScore ? { followScore: true } : {}),
      tracks,
      ...(scenes.length ? { scenes: normalizeSceneMarks(scenes) } : {}),
    };
  }
  // Adding: convert the new ticks to the song's own tick grid through the shared time line.
  const convert = (tick: number) => tickAtSeconds(base, secondsAtTick(file, tick));
  return {
    ...base,
    tracks: [
      ...base.tracks,
      ...tracks.map((track) => ({
        ...track,
        events: track.events.map((e) =>
          e.k === 'note'
            ? { ...e, t: convert(e.t), d: Math.max(1, convert(e.t + e.d) - convert(e.t)) }
            : { ...e, t: convert(e.t) },
        ),
      })),
    ],
  };
}

/** Writes the song as a standard MIDI file (format 1: a tempo track, then one track per track). */
export function writeMidiFile(song: MidiSong): Uint8Array {
  const chunks: number[][] = [];
  const varLen = (value: number, out: number[]) => {
    const bytes = [value & 0x7f];
    while ((value >>= 7)) bytes.unshift((value & 0x7f) | 0x80);
    out.push(...bytes);
  };
  const ascii = (s: string) => Array.from(new TextEncoder().encode(s)).slice(0, 127);
  const track = (events: { t: number; bytes: number[]; order: number }[]) => {
    const out: number[] = [];
    let last = 0;
    events.sort((a, b) => a.t - b.t || a.order - b.order);
    for (const e of events) {
      varLen(e.t - last, out);
      out.push(...e.bytes);
      last = e.t;
    }
    out.push(0, 0xff, 0x2f, 0);
    return out;
  };
  const tempo = song.tempos.map((x) => {
    const micro = Math.round(60000000 / x.bpm);
    return { t: x.t, bytes: [0xff, 0x51, 3, (micro >> 16) & 255, (micro >> 8) & 255, micro & 255], order: 0 };
  });
  const meters = song.meters.map((m) => ({
    t: m.t,
    bytes: [0xff, 0x58, 4, m.n, Math.max(0, Math.round(Math.log2(m.d))), 24, 8],
    order: 0,
  }));
  chunks.push(track([...tempo, ...meters]));
  for (const item of song.tracks) {
    const ch = (item.channel - 1) & 15;
    const name = ascii(item.name);
    const events: { t: number; bytes: number[]; order: number }[] = [
      { t: 0, bytes: [0xff, 0x03, name.length, ...name], order: 0 },
    ];
    for (const e of item.events) {
      if (e.l) {
        const l = ascii(e.l);
        events.push({ t: e.t, bytes: [0xff, 0x06, l.length, ...l], order: 1 });
      }
      if (e.k === 'note') {
        events.push({ t: e.t, bytes: [0x90 | ch, e.n, e.v], order: 3 });
        events.push({ t: e.t + e.d, bytes: [0x80 | ch, e.n, 0], order: 2 });
      } else
        events.push({ t: e.t, bytes: messageBytes(e, item.channel)[0], order: e.k === 'pc' ? 1.5 : 1.7 });
    }
    chunks.push(track(events));
  }
  const out: number[] = [
    0x4d,
    0x54,
    0x68,
    0x64,
    0,
    0,
    0,
    6,
    0,
    1,
    (chunks.length >> 8) & 255,
    chunks.length & 255,
  ];
  out.push((song.ppq >> 8) & 255, song.ppq & 255);
  for (const chunk of chunks) {
    const n = chunk.length;
    out.push(0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...chunk);
  }
  return Uint8Array.from(out);
}
