import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  createMeter,
  dbToFader,
  faderToDb,
  formatDb,
  LEVEL_MAX,
  LEVEL_MIN,
  METER_FLOOR,
  meterShare,
  roundLevel,
  stepMeter,
  toDb,
  type Meter,
} from './levelScale';
import { t } from './i18n';

type Side = 'before' | 'after';
type MonitorLevel = { input: number } & Record<Side, number>;

/** How often the levels are read, in ms; drawing between two readings would show nothing new. */
const READ_MS = 40;

/** The levels before and after the chain; tells its listeners after every reading. */
export type ChainLevelSource = Record<Side, Meter> & {
  input: number | null;
  listeners: Set<() => void>;
  reset: (side: Side) => void;
};

function createSource(input: number | null): ChainLevelSource {
  const source: ChainLevelSource = {
    input,
    before: createMeter(),
    after: createMeter(),
    listeners: new Set(),
    reset: (side) => {
      source[side].clip = false;
      source.listeners.forEach((listener) => listener());
    },
  };
  return source;
}

/**
 * The live levels of `input` (0 = input 1) around its chain, read from the native engine while
 * the page is visible; null: nothing is heard live, the meters rest.
 */
export function useChainLevels(input: number | null): ChainLevelSource {
  // Another input (or monitoring switched on again) starts with fresh meters.
  const source = useMemo(() => createSource(input), [input]);
  useEffect(() => {
    if (input === null || !isTauri()) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      if (!document.hidden) {
        const levels = await invoke<MonitorLevel[]>('native_monitor_levels').catch(() => []);
        if (!alive) return;
        const level = levels?.find((entry) => entry.input === input);
        const now = performance.now();
        stepMeter(source.before, toDb(level?.before ?? 0), now);
        stepMeter(source.after, toDb(level?.after ?? 0), now);
        source.listeners.forEach((listener) => listener());
      }
      timer = setTimeout(() => void read(), READ_MS);
    };
    void read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [input, source]);
  return source;
}

const MARKS = [-60, -40, -20, -10, 0];

/** Bar, scale, held peak and "clip" of one side; drawn without React, 25 times a second. */
function useMeter(levels: ChainLevelSource | undefined, side: Side) {
  const bar = useRef<HTMLDivElement | null>(null);
  const peak = useRef<HTMLSpanElement | null>(null);
  const [clip, setClip] = useState(false);
  useEffect(() => {
    if (!levels) return;
    const draw = () => {
      const { value, hold, clip: clipped } = levels[side];
      const heard = hold > METER_FLOOR;
      bar.current?.style.setProperty('--level', String(meterShare(value)));
      bar.current?.style.setProperty('--peak', String(meterShare(hold)));
      bar.current?.classList.toggle('heard', heard);
      if (peak.current)
        peak.current.textContent = heard ? t('Peak {level}', { level: formatDb(Math.min(0, hold), 0) }) : '–';
      setClip(clipped);
    };
    draw();
    levels.listeners.add(draw);
    return () => {
      levels.listeners.delete(draw);
    };
  }, [levels, side]);
  return { bar, peak, clip };
}

/** One end of the chain with its meter: `children` name it, `extra` stands beside the bar. */
export function ChainMeter({
  levels,
  side,
  across,
  label,
  children,
  extra,
  foot,
}: {
  /** None: there is nothing to measure here, only `extra` is shown. */
  levels?: ChainLevelSource;
  side: Side;
  /** The chain runs downwards: the bar lies across. Otherwise it stands upright. */
  across: boolean;
  label: string;
  children: ReactNode;
  extra?: ReactNode;
  foot?: ReactNode;
}) {
  const { bar, peak, clip } = useMeter(levels, side);
  return (
    <div className={`fx-end ${side} ${across ? 'across' : 'upright'}`}>
      <div className="fx-end-head">
        {children}
        {levels && across && <span className="fx-peak" ref={peak} />}
        {levels && (
          <button
            className={clip ? 'fx-clip on' : 'fx-clip'}
            disabled={!clip}
            title={clip ? t('Too loud. Tap to reset.') : undefined}
            onClick={() => levels.reset(side)}
          >
            Clip
          </button>
        )}
      </div>
      <div className="fx-end-body">
        {levels && (
          <div className="fx-meter" role="img" aria-label={label}>
            <div className="fx-meter-bar" ref={bar}>
              <i />
              <u />
            </div>
            <div className="fx-meter-scale" aria-hidden="true">
              {MARKS.map((db) => (
                <span key={db} style={{ ['--at' as string]: meterShare(db) }}>
                  {String(db).replace('-', '−')}
                </span>
              ))}
            </div>
          </div>
        )}
        {extra}
      </div>
      {foot}
      {levels && !across && side === 'before' && <span className="fx-peak" ref={peak} />}
    </div>
  );
}

/** The fader's own scale: it reaches beyond 0 dB, the meter does not. */
const FADER_MARKS = [LEVEL_MIN, -30, -12, 0, LEVEL_MAX];

/** Two taps on the fader within this time set 0 dB. */
const DOUBLE_TAP_MS = 320;
/** How far a finger may wander and still tap, in px. */
const TAP_SLOP = 5;

/** The chain's output: its level after the fader, the fader and half-decibel steps. */
export function OutputFader({
  value,
  onChange,
  across,
  levels,
  mono,
  cabinet,
}: {
  value: number;
  onChange: (db: number) => void;
  across: boolean;
  levels?: ChainLevelSource;
  /** Both sides go out mixed into one: said here, so that it is not forgotten with headphones. */
  mono?: boolean;
  /** A real guitar cabinet is on the output: the chain's are out, or one is inside the amp model. */
  cabinet?: 'none' | 'amp';
}) {
  const drag = useRef<{ x: number; y: number; share: number; moved: boolean } | null>(null);
  const lastTap = useRef(-Infinity);
  const set = (db: number) => {
    const next = roundLevel(db);
    if (next !== value) onChange(next);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    let share = dbToFader(value);
    // A click jumps there. A finger only moves the fader from where it is: a tap while
    // scrolling must not make the guitar suddenly loud.
    if (event.pointerType === 'mouse' && !(event.target as HTMLElement).closest('.fx-fader-thumb')) {
      const box = event.currentTarget.getBoundingClientRect();
      share = across ? (event.clientX - box.left) / box.width : (box.bottom - event.clientY) / box.height;
      set(faderToDb(share));
    }
    drag.current = { x: event.clientX, y: event.clientY, share, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const by = across ? event.clientX - d.x : d.y - event.clientY;
    if (!d.moved && Math.abs(by) < TAP_SLOP) return;
    d.moved = true;
    const box = event.currentTarget.getBoundingClientRect();
    set(faderToDb(d.share + by / (across ? box.width : box.height)));
  };
  const up = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    if (event.timeStamp - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = -Infinity;
      set(0);
    } else lastTap.current = event.timeStamp;
  };
  const step = (by: number) => (
    <button
      className="fx-level-step"
      aria-label={by < 0 ? t('0.5 dB quieter') : t('0.5 dB louder')}
      disabled={by < 0 ? value <= LEVEL_MIN : value >= LEVEL_MAX}
      onClick={() => set(value + by)}
    >
      {by < 0 ? '−' : '+'}
    </button>
  );
  const shown = <output className="fx-level-value">{formatDb(value)}</output>;
  const slider = (
    <div
      className="fx-fader"
      role="slider"
      tabIndex={0}
      aria-label={t('Output')}
      aria-orientation={across ? 'horizontal' : 'vertical'}
      aria-valuemin={LEVEL_MIN}
      aria-valuemax={LEVEL_MAX}
      aria-valuenow={value}
      aria-valuetext={formatDb(value)}
      title={t('Double-tap: 0 dB')}
      style={{ '--at': dbToFader(value), '--zero': dbToFader(0) } as CSSProperties}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        const by = {
          ArrowUp: 0.5,
          ArrowRight: 0.5,
          ArrowDown: -0.5,
          ArrowLeft: -0.5,
          PageUp: 3,
          PageDown: -3,
        }[event.key];
        if (!by) return;
        event.preventDefault();
        set(value + by);
      }}
    >
      <span className="fx-fader-track" />
      <span className="fx-fader-fill" />
      <span className="fx-fader-zero" />
      <span className="fx-fader-thumb" />
      {FADER_MARKS.map((db) => (
        <small
          key={db}
          className={db === 0 ? 'zero' : undefined}
          aria-hidden="true"
          style={{ '--mark': dbToFader(db) } as CSSProperties}
        >
          {db > 0 ? `+${db}` : String(db).replace('-', '−')}
        </small>
      ))}
    </div>
  );
  const row = (middle: ReactNode) => (
    <div className="fx-level-row">
      {step(-0.5)}
      {middle}
      {step(0.5)}
    </div>
  );
  return (
    <ChainMeter
      levels={levels}
      side="after"
      across={across}
      label={t('Output level')}
      extra={across ? undefined : slider}
      foot={row(across ? slider : shown)}
    >
      <strong>OUT</strong>
      {(mono || cabinet) && (
        <span className="fx-signs">
          {mono && (
            <span className="fx-mono" title={t('Mono output is on (settings → Playback).')}>
              {t('Mono')}
            </span>
          )}
          {cabinet && (
            <span className="fx-mono" title={t('“Real guitar cabinet” is on (settings → Playback).')}>
              {cabinet === 'amp' ? t('Cab in the amp') : t('No cab')}
            </span>
          )}
        </span>
      )}
      {across && shown}
    </ChainMeter>
  );
}

/** One line below the chain: what to turn when a level is not right. */
export function LevelNote({ levels, live }: { levels: ChainLevelSource; live: boolean }) {
  const [state, setState] = useState<'in' | 'out' | 'quiet' | ''>('');
  useEffect(() => {
    const read = () =>
      setState(levels.before.clip ? 'in' : levels.after.clip ? 'out' : levels.before.quiet ? 'quiet' : '');
    read();
    levels.listeners.add(read);
    return () => {
      levels.listeners.delete(read);
    };
  }, [levels]);
  if (!live || !state) return null;
  return (
    <p className={state === 'quiet' ? 'fx-level-note' : 'fx-level-note hot'} role="status">
      {state === 'in'
        ? t('The input is too loud: turn down the gain on the interface.')
        : state === 'out'
          ? t('The output is too loud: turn down the output.')
          : t('The input is very quiet: turn up the gain on the interface.')}
    </p>
  );
}
