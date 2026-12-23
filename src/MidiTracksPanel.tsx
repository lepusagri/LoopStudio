import { useMemo, useRef, useState, type MouseEvent } from 'react';
import { t } from './i18n';
import { DropZone } from './DropZone';
import { formatTime, noteName, type Loop } from './music';
import { usePlaybackTime, type PlaybackClock } from './playbackClock';
import type { ScoreSync } from './scoreSync';
import {
  barBeatAt,
  describeEvent,
  emptyMidiSong,
  formatBarBeat,
  groupEvents,
  mediaAtTick,
  messageBytes,
  midiSongUsed,
  newTrackId,
  parseBarBeat,
  readMidiFile,
  replaceGroup,
  snapTick,
  songFromFile,
  tickAtBar,
  tickAtMedia,
  writeMidiFile,
  type ImportedFile,
  type MidiEvent,
  type MidiSong,
  type MidiTrack,
} from './midiSong';
import { saveMidiFile } from './midiOutput';

const TRACK_COLORS = ['#ff6fae', '#7bd88f', '#b49cff', '#4cc9f0', '#f5a524', '#ff8a65'];
/** The event list shows at most this many rows (a drum track can have thousands of notes). */
const LIST_LIMIT = 400;

type Props = {
  song: MidiSong | null;
  onSong: (song: MidiSong | null) => void;
  duration: number;
  clock: PlaybackClock;
  onSeek: (time: number) => void;
  /** The score's sync with the recording, when the project has a synced score. */
  scoreSync: ScoreSync | null | undefined;
  tempo: { bpm: number | null; beatsPerBar: number; beatUnit: number };
  loops: Loop[];
  /** Output names known on this device, offered for new tracks. */
  outputs: string[];
  /** Sends messages to a track's output now (to try a command). */
  onSend: (output: string, messages: number[][]) => Promise<void>;
  recordingName: string;
  disabled?: boolean;
  /** Why nothing is sent on this device (no output, Android, …); shown above the tracks. */
  notice?: string;
};

export function MidiTracksPanel(props: Props) {
  const { song, onSong, duration, scoreSync, disabled } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const [group, setGroup] = useState<number | null>(null);
  const [imported, setImported] = useState<{ name: string; file: ImportedFile } | null>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const base = song ?? emptyMidiSong(props.tempo.bpm, props.tempo.beatsPerBar, props.tempo.beatUnit);
  const mapping = useMemo(() => ({ song: base, sync: scoreSync }), [base, scoreSync]);
  const track = base.tracks.find((x) => x.id === selected) ?? base.tracks[0] ?? null;
  const length = Math.max(duration, 1);
  const pct = (time: number) => `${Math.max(0, Math.min(100, (time / length) * 100))}%`;

  function update(next: MidiSong) {
    onSong(midiSongUsed(next) ? next : null);
  }
  function changeTrack(id: string, patch: Partial<MidiTrack>) {
    update({ ...base, tracks: base.tracks.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  }
  function addTrack() {
    const id = newTrackId();
    const output = props.outputs[0] ?? 'FM3';
    update({ ...base, tracks: [...base.tracks, { id, name: output, output, channel: 1, events: [] }] });
    setSelected(id);
    setGroup(null);
  }
  function removeTrack(id: string) {
    update({ ...base, tracks: base.tracks.filter((x) => x.id !== id) });
    setGroup(null);
  }
  /** Tick at a recording time, on the nearest beat. */
  function beatTick(media: number) {
    return snapTick(tickAtMedia(mapping, media), base.ppq);
  }
  function addGroupAt(target: MidiTrack, tick: number) {
    if (target.events.some((e) => e.t === tick)) {
      setSelected(target.id);
      setGroup(tick);
      return;
    }
    const last = [...target.events].reverse().find((e) => e.k === 'pc' && e.t < tick);
    const event: MidiEvent = { k: 'pc', t: tick, p: last && last.k === 'pc' ? Math.min(127, last.p + 1) : 0 };
    update({
      ...base,
      tracks: base.tracks.map((x) => (x.id === target.id ? replaceGroup(x, tick, [event]) : x)),
    });
    setSelected(target.id);
    setGroup(tick);
  }
  function laneTime(event: MouseEvent<HTMLElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return ((event.clientX - box.left) / Math.max(1, box.width)) * length;
  }

  async function chooseFile(file: File | undefined) {
    if (!file) return;
    setError('');
    try {
      const read = readMidiFile(await file.arrayBuffer());
      if (!read.tracks.length) throw new Error(t('The MIDI file contains no channel messages.'));
      setImported({ name: file.name, file: read });
    } catch (e) {
      setError(
        t('The MIDI file cannot be read: {reason}', { reason: e instanceof Error ? e.message : String(e) }),
      );
    }
  }
  async function exportFile() {
    setError('');
    try {
      if (await saveMidiFile(writeMidiFile(base), props.recordingName)) setInfo(t('MIDI file saved.'));
    } catch (e) {
      setError(String(e));
    }
  }

  // Bar lines on the recording's time line (every bar, labels thinned out to fit).
  const bars = useMemo(() => {
    if (!song) return [];
    const list: { bar: number; time: number }[] = [];
    for (let bar = 1; bar < 2000; bar++) {
      const time = mediaAtTick(mapping, tickAtBar(base, bar));
      if (time > length) break;
      if (time >= 0) list.push({ bar, time });
    }
    return list;
  }, [song, mapping, base, length]);
  const labelEvery = Math.max(1, [1, 2, 4, 8, 16, 32].find((n) => bars.length / n <= 24) ?? 64);

  const groups = track ? groupEvents(track) : [];
  const current = group !== null ? (groups.find((g) => g.t === group) ?? null) : null;
  const ownSync = !base.followScore || !scoreSync;

  return (
    <div className="midi-tracks">
      <div className="midi-tracks-toolbar">
        <DropZone
          accept={['mid', 'midi']}
          multiple={false}
          disabled={disabled}
          onFiles={([file]) => void chooseFile(file)}
        >
          <button
            className="button light small"
            disabled={disabled}
            onClick={() => fileInput.current?.click()}
          >
            {t('Take over a MIDI file …')}
          </button>
        </DropZone>
        <button
          className="button subtle small"
          disabled={disabled || !song}
          onClick={() => void exportFile()}
        >
          {t('Export (.mid)')}
        </button>
        <button className="button subtle small" disabled={disabled} onClick={addTrack}>
          {t('+ Track')}
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".mid,.midi,audio/midi,audio/x-midi"
          hidden
          onChange={(e) => {
            void chooseFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        {song && (
          <div className="midi-align">
            {scoreSync && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={!!base.followScore}
                  disabled={disabled}
                  onChange={(e) => update({ ...base, followScore: e.target.checked || undefined })}
                />
                {t('Follow the score’s bar anchors')}
              </label>
            )}
            {ownSync && (
              <>
                <label>
                  <small>{t('Bar 1 at')}</small>
                  <TimeInput
                    value={base.start}
                    disabled={disabled}
                    onChange={(start) => update({ ...base, start })}
                  />
                </label>
                <button
                  className="button subtle small"
                  disabled={disabled}
                  title={t('Bar 1 of the MIDI tracks starts where the recording is now')}
                  onClick={() => update({ ...base, start: Math.round(props.clock.get() * 1000) / 1000 })}
                >
                  {t('Here')}
                </button>
                <label>
                  <small>{t('Tempo factor (%)')}</small>
                  <input
                    type="number"
                    min={25}
                    max={400}
                    step={0.1}
                    value={Math.round(base.rate * 1000) / 10}
                    disabled={disabled}
                    onChange={(e) => {
                      const rate = Number(e.target.value) / 100;
                      if (rate >= 0.25 && rate <= 4) update({ ...base, rate });
                    }}
                  />
                </label>
              </>
            )}
          </div>
        )}
      </div>
      {props.notice && <p className="side-hint">{props.notice}</p>}
      {error && <p className="analysis-error">{error}</p>}
      {info && !error && (
        <p className="side-hint" role="status">
          {info}
        </p>
      )}
      {!song?.tracks.length ? (
        <div className="midi-empty">
          <p>
            {t(
              'MIDI tracks play with the song and go to external devices: commands for an effects unit (program and controller changes), drums for an e-drum module, keys for a keyboard. Nothing of it sounds in LoopStudio.',
            )}
          </p>
          <p>{t('Take over a MIDI file made for the song, or add a track and set commands by hand.')}</p>
        </div>
      ) : (
        <div className="midi-arrange">
          <div className="midi-head midi-head-plain">
            <small>{t('Bar')}</small>
          </div>
          <div className="midi-ruler" onClick={(e) => props.onSeek(laneTime(e))}>
            {bars.map(({ bar, time }) => (
              <span
                key={bar}
                className={(bar - 1) % labelEvery === 0 ? 'major' : ''}
                style={{ left: pct(time) }}
              >
                {(bar - 1) % labelEvery === 0 ? bar : ''}
              </span>
            ))}
            <Playhead clock={props.clock} length={length} />
          </div>
          <div className="midi-head midi-head-plain">
            <small>{t('Loops')}</small>
          </div>
          <div className="midi-loops" onClick={(e) => props.onSeek(laneTime(e))}>
            {props.loops.map((loop) => (
              <span
                key={loop.id}
                style={{ left: pct(loop.start), width: `calc(${pct(loop.end - loop.start)} - 2px)` }}
                title={loop.name}
              >
                {loop.name}
              </span>
            ))}
            <Playhead clock={props.clock} length={length} />
          </div>
          {base.tracks.map((item, index) => {
            const color = TRACK_COLORS[index % TRACK_COLORS.length];
            const isSelected = track?.id === item.id;
            return (
              <TrackRow
                key={item.id}
                track={item}
                color={color}
                selected={isSelected}
                selectedTick={isSelected ? group : null}
                outputs={props.outputs}
                disabled={disabled}
                timeOf={(tick) => mediaAtTick(mapping, tick)}
                pct={pct}
                clock={props.clock}
                length={length}
                onSelect={() => {
                  setSelected(item.id);
                  if (!isSelected) setGroup(null);
                }}
                onChange={(patch) => changeTrack(item.id, patch)}
                onRemove={() => removeTrack(item.id)}
                onPick={(tick) => {
                  setSelected(item.id);
                  setGroup(tick);
                }}
                onAdd={(e) => addGroupAt(item, beatTick(laneTime(e)))}
              />
            );
          })}
        </div>
      )}
      {!!song?.tracks.length && track && (
        <div className="midi-editor">
          <section className="midi-list">
            <div className="midi-card-head">
              <strong>{t('Events · {track}', { track: track.name })}</strong>
              <button
                className="button subtle small"
                disabled={disabled}
                onClick={() => addGroupAt(track, beatTick(props.clock.get()))}
              >
                {t('+ Event at the playback position')}
              </button>
            </div>
            {groups.length ? (
              <div className="midi-list-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{t('Bar')}</th>
                      <th>{t('Time')}</th>
                      <th>{t('Name')}</th>
                      <th>{t('Commands')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.slice(0, LIST_LIMIT).map((g) => (
                      <tr
                        key={g.t}
                        className={g.t === group ? 'selected' : ''}
                        onClick={() => setGroup(g.t)}
                        onDoubleClick={() => props.onSeek(mediaAtTick(mapping, g.t))}
                      >
                        <td>{formatBarBeat(base, g.t)}</td>
                        <td>{formatTime(mediaAtTick(mapping, g.t))}</td>
                        <td>{g.label}</td>
                        <td>
                          {g.events.slice(0, 4).map((e, i) => (
                            <span key={i} className="midi-pill">
                              {describeEvent(e, (n) => noteName(n, true))}
                            </span>
                          ))}
                          {g.events.length > 4 && <span className="midi-pill">+{g.events.length - 4}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {groups.length > LIST_LIMIT && (
                  <small>
                    {t('The first {n} of {total} places are listed.', {
                      n: LIST_LIMIT,
                      total: groups.length,
                    })}
                  </small>
                )}
              </div>
            ) : (
              <p className="side-hint">
                {t('No events yet. Double-click the track or use “+ Event at the playback position”.')}
              </p>
            )}
          </section>
          {current && (
            <GroupEditor
              key={`${track.id}:${current.t}`}
              song={base}
              track={track}
              tick={current.t}
              label={current.label}
              events={current.events}
              time={mediaAtTick(mapping, current.t)}
              disabled={disabled}
              onChange={(tick, events) => {
                update({
                  ...base,
                  tracks: base.tracks.map((x) =>
                    x.id === track.id ? moveGroup(x, current.t, tick, events) : x,
                  ),
                });
                setGroup(events.length ? tick : null);
              }}
              onSend={(events) =>
                props
                  .onSend(
                    track.output,
                    events.flatMap((e) => messageBytes(e, track.channel)),
                  )
                  .then(
                    () => setError(''),
                    (e) => setError(String(e)),
                  )
              }
              onSeek={() => props.onSeek(mediaAtTick(mapping, current.t))}
            />
          )}
        </div>
      )}
      {imported && (
        <ImportDialog
          name={imported.name}
          file={imported.file}
          hasTracks={!!song?.tracks.length}
          outputs={props.outputs}
          canFollow={!!scoreSync}
          onCancel={() => setImported(null)}
          onTake={(chosen, replace, follow) => {
            const next = songFromFile(imported.file, chosen, song, replace);
            update(follow === undefined ? next : { ...next, followScore: follow || undefined });
            setImported(null);
            setSelected(next.tracks[replace ? 0 : base.tracks.length]?.id ?? null);
            setGroup(null);
            setInfo(t('{n} tracks taken over from {file}.', { n: chosen.length, file: imported.name }));
          }}
        />
      )}
    </div>
  );
}

/** Moves the events of one place to another tick (joining what is already there). */
function moveGroup(track: MidiTrack, from: number, to: number, events: MidiEvent[]): MidiTrack {
  const rest = track.events.filter((e) => e.t !== from);
  return { ...track, events: [...rest, ...events.map((e) => ({ ...e, t: to }))].sort((a, b) => a.t - b.t) };
}

export function Playhead({ clock, length }: { clock: PlaybackClock; length: number }) {
  const time = usePlaybackTime(clock);
  return (
    <i className="midi-playhead" style={{ left: `${Math.max(0, Math.min(100, (time / length) * 100))}%` }} />
  );
}

function TrackRow(props: {
  track: MidiTrack;
  color: string;
  selected: boolean;
  selectedTick: number | null;
  outputs: string[];
  disabled?: boolean;
  timeOf: (tick: number) => number;
  pct: (time: number) => string;
  clock: PlaybackClock;
  length: number;
  onSelect: () => void;
  onChange: (patch: Partial<MidiTrack>) => void;
  onRemove: () => void;
  onPick: (tick: number) => void;
  onAdd: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  const { track, color, pct, timeOf } = props;
  const listId = `midi-outputs-${track.id}`;
  const notes = track.events.filter((e) => e.k === 'note');
  const commands = groupEvents({ ...track, events: track.events.filter((e) => e.k !== 'note') });
  const range = notes.reduce((r, e) => [Math.min(r[0], e.n), Math.max(r[1], e.n)], [127, 0]);
  const span = Math.max(1, range[1] - range[0]);
  // Dense controller streams (expression, sustain) draw as ticks, not as labelled chips.
  const chips = commands.length <= 200;
  return (
    <>
      <div
        className={`midi-head ${props.selected ? 'selected' : ''}`}
        style={{ ['--track' as string]: color }}
        onClick={props.onSelect}
      >
        <input
          className="midi-name"
          value={track.name}
          maxLength={80}
          disabled={props.disabled}
          aria-label={t('Track name')}
          onChange={(e) => props.onChange({ name: e.target.value })}
        />
        <div className="midi-head-row">
          <input
            className="midi-output"
            list={listId}
            value={track.output}
            maxLength={80}
            disabled={props.disabled}
            title={t('Output')}
            aria-label={t('Output')}
            onChange={(e) => props.onChange({ output: e.target.value })}
          />
          <datalist id={listId}>
            {props.outputs.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
          <select
            value={track.channel}
            disabled={props.disabled}
            title={t('MIDI channel')}
            aria-label={t('MIDI channel')}
            onChange={(e) => props.onChange({ channel: Number(e.target.value) })}
          >
            {Array.from({ length: 16 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {t('Ch {n}', { n: i + 1 })}
              </option>
            ))}
          </select>
        </div>
        <div className="midi-head-row">
          <button
            className={`midi-toggle ${track.mute ? 'on' : ''}`}
            title={t('Mute')}
            aria-pressed={!!track.mute}
            onClick={(e) => {
              e.stopPropagation();
              props.onChange({ mute: !track.mute || undefined });
            }}
          >
            M
          </button>
          <button
            className={`midi-toggle ${track.solo ? 'on' : ''}`}
            title={t('Solo')}
            aria-pressed={!!track.solo}
            onClick={(e) => {
              e.stopPropagation();
              props.onChange({ solo: !track.solo || undefined });
            }}
          >
            S
          </button>
          <button
            className="midi-toggle"
            title={t('Remove track')}
            disabled={props.disabled}
            onClick={(e) => {
              e.stopPropagation();
              props.onRemove();
            }}
          >
            ✕
          </button>
        </div>
      </div>
      <div
        className={`midi-lane ${props.selected ? 'selected' : ''} ${track.mute ? 'muted' : ''}`}
        style={{ ['--track' as string]: color }}
        onClick={props.onSelect}
        onDoubleClick={props.disabled ? undefined : props.onAdd}
        title={t('Double-click: new event on the nearest beat')}
      >
        {notes.map((e, i) => {
          const start = timeOf(e.t);
          return (
            <span
              key={`n${i}`}
              className="midi-note"
              style={{
                left: pct(start),
                width: `max(2px, ${pct(timeOf(e.t + e.d) - start)})`,
                top: `${8 + (1 - (e.n - range[0]) / span) * 70}%`,
              }}
            />
          );
        })}
        {commands.map((g) =>
          chips ? (
            <button
              key={`c${g.t}`}
              className={`midi-chip ${props.selectedTick === g.t ? 'selected' : ''}`}
              style={{ left: pct(timeOf(g.t)) }}
              title={g.label || undefined}
              onClick={(e) => {
                e.stopPropagation();
                props.onPick(g.t);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {describeEvent(g.events[0], (n) => noteName(n, true)).split(' =')[0]}
              {g.events.length > 1 ? ` +${g.events.length - 1}` : ''}
            </button>
          ) : (
            <i key={`c${g.t}`} className="midi-tick" style={{ left: pct(timeOf(g.t)) }} />
          ),
        )}
        <Playhead clock={props.clock} length={props.length} />
      </div>
    </>
  );
}

type Kind = 'pc' | 'cc' | 'note';

function GroupEditor(props: {
  song: MidiSong;
  track: MidiTrack;
  tick: number;
  label: string;
  events: MidiEvent[];
  time: number;
  disabled?: boolean;
  onChange: (tick: number, events: MidiEvent[]) => void;
  onSend: (events: MidiEvent[]) => void;
  onSeek: () => void;
}) {
  const { song, tick, events, disabled } = props;
  const [position, setPosition] = useState(formatBarBeat(song, tick));
  const [name, setName] = useState(props.label);
  const withLabel = (list: MidiEvent[], label: string) =>
    list.map((e, i) => {
      const { l: _drop, ...rest } = e;
      void _drop;
      return (i === 0 && label ? { ...rest, l: label } : rest) as MidiEvent;
    });
  const set = (index: number, next: MidiEvent) =>
    props.onChange(
      tick,
      withLabel(
        events.map((e, i) => (i === index ? next : e)),
        name,
      ),
    );
  const kindOf = (kind: Kind, e: MidiEvent): MidiEvent =>
    kind === 'pc'
      ? { k: 'pc', t: tick, p: e.k === 'pc' ? e.p : 0 }
      : kind === 'cc'
        ? { k: 'cc', t: tick, n: e.k === 'cc' ? e.n : 34, v: e.k === 'cc' ? e.v : 0 }
        : {
            k: 'note',
            t: tick,
            n: e.k === 'note' ? e.n : 60,
            v: e.k === 'note' ? e.v : 100,
            d: e.k === 'note' ? e.d : song.ppq,
          };
  const clamp = (value: string, min: number, max: number) =>
    Math.max(min, Math.min(max, Math.round(Number(value)) || 0));
  const { bar } = barBeatAt(song, tick);
  return (
    <section className="midi-group">
      <div className="midi-card-head">
        <strong>{name || t('Bar {n}', { n: bar })}</strong>
        <div>
          <button className="button subtle small" onClick={props.onSeek}>
            {t('Go there')}
          </button>
          <button className="button light small" onClick={() => props.onSend(events)}>
            {t('Send now')}
          </button>
        </div>
      </div>
      <div className="midi-group-fields">
        <label>
          <small>{t('Name')}</small>
          <input
            type="text"
            value={name}
            maxLength={80}
            disabled={disabled}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => props.onChange(tick, withLabel(events, name.trim()))}
          />
        </label>
        <label>
          <small>{t('Bar.beat')}</small>
          <input
            type="text"
            value={position}
            disabled={disabled}
            onChange={(e) => setPosition(e.target.value)}
            onBlur={() => {
              const next = parseBarBeat(song, position);
              if (next === null) setPosition(formatBarBeat(song, tick));
              else if (next !== tick) props.onChange(next, withLabel(events, name.trim()));
            }}
          />
        </label>
        <span className="midi-time">{formatTime(props.time)}</span>
      </div>
      {events.map((e, i) => (
        <div key={i} className="midi-message">
          <label>
            <small>{t('Command')}</small>
            <select
              value={e.k}
              disabled={disabled}
              onChange={(ev) => set(i, kindOf(ev.target.value as Kind, e))}
            >
              <option value="pc">{t('Program change')}</option>
              <option value="cc">{t('Control change')}</option>
              <option value="note">{t('Note')}</option>
            </select>
          </label>
          {e.k === 'pc' && (
            <label>
              <small>{t('Program (1–128)')}</small>
              <input
                type="number"
                min={1}
                max={128}
                value={e.p + 1}
                disabled={disabled}
                onChange={(ev) => set(i, { ...e, p: clamp(ev.target.value, 1, 128) - 1 })}
              />
            </label>
          )}
          {e.k === 'cc' && (
            <>
              <label>
                <small>{t('Controller')}</small>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={e.n}
                  disabled={disabled}
                  onChange={(ev) => set(i, { ...e, n: clamp(ev.target.value, 0, 127) })}
                />
              </label>
              <label>
                <small>{t('Value')}</small>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={e.v}
                  disabled={disabled}
                  onChange={(ev) => set(i, { ...e, v: clamp(ev.target.value, 0, 127) })}
                />
              </label>
            </>
          )}
          {e.k === 'note' && (
            <>
              <label>
                <small>{t('Note ({name})', { name: noteName(e.n, true) })}</small>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={e.n}
                  disabled={disabled}
                  onChange={(ev) => set(i, { ...e, n: clamp(ev.target.value, 0, 127) })}
                />
              </label>
              <label>
                <small>{t('Velocity')}</small>
                <input
                  type="number"
                  min={1}
                  max={127}
                  value={e.v}
                  disabled={disabled}
                  onChange={(ev) => set(i, { ...e, v: clamp(ev.target.value, 1, 127) })}
                />
              </label>
            </>
          )}
          <button
            className="button subtle small"
            title={t('Remove command')}
            disabled={disabled}
            onClick={() =>
              props.onChange(
                tick,
                withLabel(
                  events.filter((_, j) => j !== i),
                  name.trim(),
                ),
              )
            }
          >
            ✕
          </button>
        </div>
      ))}
      <div className="midi-group-actions">
        <button
          className="button subtle small"
          disabled={disabled}
          onClick={() =>
            props.onChange(tick, withLabel([...events, { k: 'cc', t: tick, n: 34, v: 0 }], name.trim()))
          }
        >
          {t('+ Command')}
        </button>
        <button
          className="button subtle small danger"
          disabled={disabled}
          onClick={() => props.onChange(tick, [])}
        >
          {t('Delete this place')}
        </button>
      </div>
      <small className="side-hint">
        {t('Fractal FM3: program change = preset, CC 34 = scene (value 0 = scene 1).')}
      </small>
    </section>
  );
}

function TimeInput({
  value,
  onChange,
  disabled,
}: {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  const shown = formatSeconds(value);
  const [text, setText] = useState(shown);
  const [last, setLast] = useState(shown);
  if (last !== shown) {
    setLast(shown);
    setText(shown);
  }
  return (
    <input
      type="text"
      className="midi-time-input"
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const parsed = parseSeconds(text);
        if (parsed === null) setText(shown);
        else onChange(parsed);
      }}
    />
  );
}

/** “1:02.345” for 62.345 s (negative with a sign). */
export function formatSeconds(value: number): string {
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  const minutes = Math.floor(abs / 60);
  const seconds = abs - minutes * 60;
  return `${sign}${minutes}:${seconds.toFixed(3).padStart(6, '0')}`;
}

/** Reads “1:02.5”, “62.5” or “-0:01.2”. */
export function parseSeconds(text: string): number | null {
  const match = /^\s*(-)?(?:(\d+):)?(\d+(?:[.,]\d+)?)\s*$/.exec(text);
  if (!match) return null;
  const value = Number(match[2] ?? 0) * 60 + Number(match[3].replace(',', '.'));
  return Number.isFinite(value) ? (match[1] ? -value : value) : null;
}

function ImportDialog(props: {
  name: string;
  file: ImportedFile;
  hasTracks: boolean;
  outputs: string[];
  canFollow: boolean;
  onCancel: () => void;
  onTake: (chosen: { index: number; output: string }[], replace: boolean, follow?: boolean) => void;
}) {
  const { file } = props;
  const guess = (index: number) => {
    const track = file.tracks[index];
    const known = props.outputs.find((o) => o.toLowerCase() === track.name.toLowerCase());
    if (known) return known;
    if (!track.notes && (track.programs || track.controllers)) return props.outputs[0] ?? 'FM3';
    return track.channel === 10 ? 'E-Drum' : track.name;
  };
  const [rows, setRows] = useState(() =>
    file.tracks.map((track, index) => ({ on: track.events.length > 0, output: guess(index) })),
  );
  const [replace, setReplace] = useState(true);
  const [follow, setFollow] = useState(props.canFollow);
  const chosen = rows.map((row, index) => ({ ...row, index })).filter((row) => row.on && row.output.trim());
  const skipped = file.tracks.reduce((n, track) => n + track.skipped, 0);
  const bpm = file.tempos.map((x) => x.bpm);
  const tempo =
    Math.min(...bpm) === Math.max(...bpm)
      ? `${Math.round(bpm[0] * 10) / 10}`
      : `${Math.round(Math.min(...bpm))}–${Math.round(Math.max(...bpm))}`;
  return (
    <div className="modal-backdrop" onClick={props.onCancel}>
      <section
        className="midi-import-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('Take over a MIDI file')}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>{t('Take over a MIDI file')}</h2>
        <p className="midi-import-file">
          <strong>{props.name}</strong>
          <small>
            {t('{n} tracks · tempo {bpm} · {length}', {
              n: file.tracks.length,
              bpm: tempo,
              length: formatTime(file.duration),
            })}
          </small>
        </p>
        <div className="midi-list-scroll">
          <table>
            <thead>
              <tr>
                <th />
                <th>{t('Track in the file')}</th>
                <th>{t('Channel')}</th>
                <th>{t('Content')}</th>
                <th>{t('Output')}</th>
              </tr>
            </thead>
            <tbody>
              {file.tracks.map((track, index) => (
                <tr key={index} className={rows[index].on ? '' : 'off'}>
                  <td>
                    <input
                      type="checkbox"
                      checked={rows[index].on}
                      aria-label={t('Take over')}
                      onChange={(e) =>
                        setRows((old) =>
                          old.map((row, i) => (i === index ? { ...row, on: e.target.checked } : row)),
                        )
                      }
                    />
                  </td>
                  <td>{track.name}</td>
                  <td>{track.channel}</td>
                  <td>
                    {[
                      track.notes ? t('{n} notes', { n: track.notes }) : '',
                      track.programs ? t('{n} PC', { n: track.programs }) : '',
                      track.controllers ? t('{n} CC', { n: track.controllers }) : '',
                    ]
                      .filter(Boolean)
                      .join(' · ') || '–'}
                  </td>
                  <td>
                    <input
                      type="text"
                      list="midi-import-outputs"
                      value={rows[index].output}
                      maxLength={80}
                      aria-label={t('Output')}
                      onChange={(e) =>
                        setRows((old) =>
                          old.map((row, i) => (i === index ? { ...row, output: e.target.value } : row)),
                        )
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <datalist id="midi-import-outputs">
            {props.outputs.map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
        </div>
        {skipped > 0 && (
          <small className="side-hint">
            {t('{n} other messages (pitch bend, aftertouch) are not taken over.', { n: skipped })}
          </small>
        )}
        {props.canFollow && (
          <label className="checkbox">
            <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
            <span>
              {t('Follow the score’s bar anchors')}
              <small>
                {' '}
                {t(
                  'For files made from the same score as the notes of this song: bar 1 and every tempo change sit where the score is synced.',
                )}
              </small>
            </span>
          </label>
        )}
        {props.hasTracks && (
          <div className="midi-import-mode">
            <label className="checkbox">
              <input type="radio" checked={replace} onChange={() => setReplace(true)} />
              {t('Replace the MIDI tracks of this song')}
            </label>
            <label className="checkbox">
              <input type="radio" checked={!replace} onChange={() => setReplace(false)} />
              {t('Add to the MIDI tracks')}
            </label>
          </div>
        )}
        <div className="midi-import-actions">
          <button className="button subtle" onClick={props.onCancel}>
            {t('Cancel')}
          </button>
          <button
            className="button light"
            disabled={!chosen.length}
            onClick={() =>
              props.onTake(
                chosen.map(({ index, output }) => ({ index, output: output.trim() })),
                replace || !props.hasTracks,
                props.canFollow ? follow : undefined,
              )
            }
          >
            {t('Take over {n} tracks', { n: chosen.length })}
          </button>
        </div>
      </section>
    </div>
  );
}

/**
 * Small MIDI button in the header: lights up while messages go out; opens a list to switch
 * tracks on and off (e.g. practise without the e-drum) and shows what is missing.
 */
export function MidiIndicator(props: {
  song: MidiSong;
  state: { active: boolean; unmapped: string[]; error: string; pulse: PlaybackClock };
  onSong: (song: MidiSong) => void;
  onSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Each batch sent restarts the dot's flash (a CSS animation keyed by the time).
  const last = usePlaybackTime(props.state.pulse);
  const problem = !!props.state.error || props.state.unmapped.length > 0;
  return (
    <div className="midi-indicator">
      <button
        className={`button subtle focus-keep ${problem ? 'midi-problem' : ''}`}
        title={t('MIDI tracks')}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span key={last} className={`midi-dot ${props.state.active ? 'on' : ''} ${last ? 'flash' : ''}`} />{' '}
        MIDI
      </button>
      {open && (
        <div className="midi-indicator-menu" role="menu">
          {props.song.tracks.map((track) => (
            <label key={track.id} className="checkbox">
              <input
                type="checkbox"
                checked={!track.mute}
                onChange={(e) =>
                  props.onSong({
                    ...props.song,
                    tracks: props.song.tracks.map((x) =>
                      x.id === track.id ? { ...x, mute: !e.target.checked || undefined } : x,
                    ),
                  })
                }
              />
              {track.name} → {track.output}
            </label>
          ))}
          {props.state.unmapped.length > 0 && (
            <p className="side-hint">
              {t('No MIDI port on this device for: {names}', { names: props.state.unmapped.join(', ') })}
            </p>
          )}
          {props.state.error && <p className="analysis-error">{props.state.error}</p>}
          <button
            className="button subtle small"
            onClick={() => {
              setOpen(false);
              props.onSettings();
            }}
          >
            {t('MIDI outputs …')}
          </button>
        </div>
      )}
    </div>
  );
}
