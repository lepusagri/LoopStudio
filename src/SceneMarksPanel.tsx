import { useMemo, useState, type MouseEvent } from 'react';
import { t } from './i18n';
import { formatTime, type Loop } from './music';
import type { PlaybackClock } from './playbackClock';
import type { ScoreSync } from './scoreSync';
import {
  emptyMidiSong,
  formatBarBeat,
  mediaAtTick,
  midiSongUsed,
  normalizeSceneMarks,
  parseBarBeat,
  snapTick,
  tickAtBar,
  tickAtMedia,
  type MidiSong,
  type SceneMark,
} from './midiSong';
import { Playhead } from './MidiTracksPanel';
import { guitarBank, presetLabel, sceneLabel, sceneName, usedScenes } from './presetBank';
import type { Preset } from './sound';
import { ToneButton, TonePicker } from './TonePicker';

/** Tints behind a scene until the next mark, by scene number. */
const SCENE_TINTS = [
  'rgba(140, 150, 166, 0.14)',
  'rgba(76, 201, 240, 0.16)',
  'rgba(245, 165, 36, 0.22)',
  'rgba(123, 216, 143, 0.16)',
  'rgba(180, 156, 255, 0.18)',
  'rgba(255, 111, 174, 0.16)',
  'rgba(255, 138, 101, 0.18)',
  'rgba(245, 165, 36, 0.12)',
];

type Props = {
  song: MidiSong | null;
  onSong: (song: MidiSong | null) => void;
  duration: number;
  clock: PlaybackClock;
  onSeek: (time: number) => void;
  scoreSync: ScoreSync | null | undefined;
  tempo: { bpm: number | null; beatsPerBar: number; beatUnit: number };
  loops: Loop[];
  presets: Preset[];
  /** The project's guitar preset, for places without a loop of their own. */
  projectGuitar: string | undefined;
  disabled?: boolean;
};

/**
 * Scene marks (preparation → sound): places in the song where the guitar sound changes to a
 * preset and scene. Each mark is a point in time, shown as a flag with a line; the tint behind
 * shows how long its scene holds. They share the MIDI tracks' tempo map and bar grid.
 */
export function SceneMarksPanel(props: Props) {
  const { song, onSong, scoreSync, disabled } = props;
  const [selected, setSelected] = useState<number | null>(null);
  const base = song ?? emptyMidiSong(props.tempo.bpm, props.tempo.beatsPerBar, props.tempo.beatUnit);
  const mapping = useMemo(() => ({ song: base, sync: scoreSync }), [base, scoreSync]);
  const marks = useMemo(() => base.scenes ?? [], [base]);
  const length = Math.max(props.duration, 1);
  const pct = (time: number) => `${Math.max(0, Math.min(100, (time / length) * 100))}%`;
  const timeOf = (tick: number) => mediaAtTick(mapping, tick);
  const bank = useMemo(() => guitarBank(props.presets), [props.presets]);
  const presetOf = (id: string | undefined) => bank.find((p) => p.id === id);
  const current = selected !== null ? (marks.find((m) => m.t === selected) ?? null) : null;

  function update(next: SceneMark[]) {
    const scenes = normalizeSceneMarks(next);
    const { scenes: _old, ...rest } = base;
    void _old;
    const changed: MidiSong = scenes.length ? { ...rest, scenes } : rest;
    onSong(midiSongUsed(changed) ? changed : null);
  }
  /** The guitar preset in effect at `time` without the marks: the loop's there, else the project's. */
  function presetAt(time: number): string | undefined {
    const loop = props.loops.find((l) => l.start <= time && time < l.end && l.sound?.guitar);
    return loop?.sound?.guitar ?? props.projectGuitar;
  }
  function addAt(time: number) {
    if (disabled) return;
    const tick = snapTick(tickAtMedia(mapping, time), base.ppq);
    if (marks.some((m) => m.t === tick)) {
      setSelected(tick);
      return;
    }
    const before = [...marks].reverse().find((m) => m.t < tick);
    const preset = before?.preset ?? presetAt(time) ?? bank[0]?.id;
    const scenes = usedScenes(presetOf(preset));
    // The next scene after the one before, so that a new mark changes something.
    const scene = scenes.find((n) => n > (before?.scene ?? 1)) ?? scenes[0] ?? 1;
    update([...marks, { t: tick, scene, ...(preset ? { preset } : {}) }]);
    setSelected(tick);
  }
  function change(tick: number, next: SceneMark) {
    update(marks.map((m) => (m.t === tick ? next : m)).filter((m) => m.t !== next.t || m === next));
    setSelected(next.t);
  }
  function laneTime(event: MouseEvent<HTMLElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return ((event.clientX - box.left) / Math.max(1, box.width)) * length;
  }

  const bars = useMemo(() => {
    const list: { bar: number; time: number }[] = [];
    for (let bar = 1; bar < 2000; bar++) {
      const time = mediaAtTick(mapping, tickAtBar(base, bar));
      if (time > length) break;
      if (time >= 0) list.push({ bar, time });
    }
    return list;
  }, [mapping, base, length]);
  const labelEvery = Math.max(1, [1, 2, 4, 8, 16, 32].find((n) => bars.length / n <= 24) ?? 64);

  const nameOf = (mark: SceneMark) => {
    const preset = presetOf(mark.preset);
    return sceneName(preset?.scenes, mark.scene) || t('Scene {n}', { n: mark.scene });
  };

  return (
    <div className="scene-marks">
      <div className="scene-marks-head">
        <strong>{t('Scene marks')}</strong>
        <small>{t('Places in the song where the guitar sound changes to another preset or scene.')}</small>
        <button
          className="button subtle small"
          disabled={disabled || !bank.length}
          onClick={() => addAt(props.clock.get())}
        >
          {t('+ Mark at the playback position')}
        </button>
      </div>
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
          <small>{t('Scenes')}</small>
        </div>
        <div
          className="scene-lane"
          onDoubleClick={(e) => addAt(laneTime(e))}
          title={disabled ? undefined : t('Double-click: new mark on the nearest beat')}
        >
          {marks.map((mark, i) => {
            const start = timeOf(mark.t);
            const end = i + 1 < marks.length ? timeOf(marks[i + 1].t) : length;
            return (
              <span
                key={`b${mark.t}`}
                className="scene-band"
                style={{
                  left: pct(start),
                  width: pct(Math.max(0, end - start)),
                  background: SCENE_TINTS[(mark.scene - 1) % SCENE_TINTS.length],
                }}
              />
            );
          })}
          {marks.map((mark) => (
            <button
              key={`f${mark.t}`}
              className={mark.t === selected ? 'scene-flag selected' : 'scene-flag'}
              style={{ left: pct(timeOf(mark.t)) }}
              title={`${formatBarBeat(base, mark.t)} · ${nameOf(mark)}`}
              onClick={(e) => {
                e.stopPropagation();
                setSelected(mark.t);
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              {nameOf(mark)}
            </button>
          ))}
          <Playhead clock={props.clock} length={length} />
        </div>
        <div className="midi-head midi-head-plain">
          <small>{t('Loops')}</small>
        </div>
        <div className="midi-loops scene-loops" onClick={(e) => props.onSeek(laneTime(e))}>
          {props.loops.map((loop) => (
            <span
              key={loop.id}
              style={{ left: pct(loop.start), width: `calc(${pct(loop.end - loop.start)} - 2px)` }}
              title={loop.name}
            >
              {loop.name}
            </span>
          ))}
          {marks.map((mark) => (
            <i
              key={`l${mark.t}`}
              className={mark.t === selected ? 'scene-line selected' : 'scene-line'}
              style={{ left: pct(timeOf(mark.t)) }}
            />
          ))}
          <Playhead clock={props.clock} length={length} />
        </div>
      </div>
      {!marks.length && (
        <p className="side-hint">
          {t(
            'No scene marks yet. Double-click the scene row or use “+ Mark at the playback position”. Without marks the presets per loop hold.',
          )}
        </p>
      )}
      {current && (
        <MarkEditor
          key={current.t}
          song={base}
          mark={current}
          time={timeOf(current.t)}
          presets={bank}
          disabled={disabled}
          onChange={(next) => change(current.t, next)}
          onRemove={() => {
            update(marks.filter((m) => m.t !== current.t));
            setSelected(null);
          }}
          onSeek={() => props.onSeek(timeOf(current.t))}
        />
      )}
    </div>
  );
}

function MarkEditor(props: {
  song: MidiSong;
  mark: SceneMark;
  time: number;
  presets: Preset[];
  disabled?: boolean;
  onChange: (mark: SceneMark) => void;
  onRemove: () => void;
  onSeek: () => void;
}) {
  const { song, mark, disabled } = props;
  const [position, setPosition] = useState(formatBarBeat(song, mark.t));
  const preset = props.presets.find((p) => p.id === mark.preset);
  const scenes = usedScenes(preset);
  return (
    <section className="scene-mark-editor">
      <div className="midi-card-head">
        <strong>{t('Mark at {place}', { place: formatBarBeat(song, mark.t) })}</strong>
        <div>
          <button className="button subtle small" onClick={props.onSeek}>
            {t('Go there')}
          </button>
          <button className="button subtle small" disabled={disabled} onClick={props.onRemove}>
            {t('Remove mark')}
          </button>
        </div>
      </div>
      <div className="midi-group-fields">
        <label>
          <small>{t('Bar.beat')}</small>
          <input
            type="text"
            value={position}
            disabled={disabled}
            onChange={(e) => setPosition(e.target.value)}
            onBlur={() => {
              const next = parseBarBeat(song, position);
              if (next === null) setPosition(formatBarBeat(song, mark.t));
              else if (next !== mark.t) props.onChange({ ...mark, t: next });
            }}
          />
        </label>
        <span className="midi-time">{formatTime(props.time)}</span>
        <div className="scene-mark-preset">
          <small>{t('Preset')}</small>
          <ToneButton
            label={t('Preset')}
            text={preset ? presetLabel(preset) : t('Missing preset')}
            scene={preset?.scenes?.[mark.scene - 1]}
            disabled={disabled}
          >
            {(close) => (
              <TonePicker
                title={t('Mark at {place}', { place: formatBarBeat(song, mark.t) })}
                presets={props.presets}
                current={preset ? { preset: preset.id, scene: mark.scene } : null}
                onPick={(id, scene) => props.onChange({ t: mark.t, scene, preset: id })}
                onClose={close}
              />
            )}
          </ToneButton>
        </div>
      </div>
      <div className="sound-segments scene-mark-scenes" role="radiogroup" aria-label={t('Scene')}>
        {(scenes.length ? scenes : [1]).map((n) => (
          <button
            key={n}
            role="radio"
            aria-checked={n === mark.scene}
            className={n === mark.scene ? 'active' : ''}
            disabled={disabled}
            onClick={() => props.onChange({ ...mark, scene: n })}
          >
            {sceneLabel(preset?.scenes, n, t('Scene'))}
          </button>
        ))}
      </div>
    </section>
  );
}
