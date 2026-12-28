import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { RotateCcw } from 'lucide-react';
import { forgetPedalPlace, usePedalPlace, type ExpressionState } from './expressionPedal';
import { t } from './i18n';

/** Ribs of the rocker's rubber. */
const RIBS = Array.from({ length: 9 }, (_, i) => (i + 1) / 10);

/** The wah's rocker from above at `place` (0 heel to 1 toe): the end tipped down looks narrower. */
export function WahRocker({ place, className }: { place: number; className: string }) {
  const tip = (0.5 - place) * 11;
  const [left, right, top, bottom] = [20, 80, 16, 116];
  const y = top + Math.abs(tip) * 0.4;
  const edge = (k: number) => tip * (1 - 2 * k);
  return (
    <svg className={className} viewBox="0 0 100 132" aria-hidden="true">
      <rect className="base" x="12" y="8" width="76" height="116" rx="8" />
      <polygon
        className="plate"
        style={{ fillOpacity: 0.55 + place * 0.45 }}
        points={`${left + tip},${y} ${right - tip},${y} ${right + tip},${bottom} ${left - tip},${bottom}`}
      />
      {RIBS.map((k) => (
        <path
          key={k}
          className="rib"
          d={`M${left + edge(k) + 6} ${y + (bottom - y) * k}H${right - edge(k) - 6}`}
        />
      ))}
    </svg>
  );
}

/** The rocker as it stands on the pedalboard. */
export function WahFace({ position }: { position: number }) {
  return <WahRocker className="pedal-wah" place={usePedalPlace() ?? position / 100} />;
}

/** The rocker to move with finger, mouse or arrow keys; it follows the expression pedal too. */
export function WahPedal({
  position,
  onChange,
  own,
  onReset,
}: {
  /** The setting on the screen, 0 to 100. */
  position: number;
  onChange: (position: number) => void;
  /** Whether the chosen scene has a place of its own. */
  own: boolean;
  onReset: () => void;
}) {
  const pedal = usePedalPlace();
  const place = pedal ?? position / 100;
  const drag = useRef<{ y: number; place: number } | null>(null);
  // A new setting, also one of another scene, counts until the pedal moves again.
  const known = useRef(position);
  useEffect(() => {
    if (known.current !== position) forgetPedalPlace();
    known.current = position;
  }, [position]);
  const set = (next: number) => {
    const value = Math.round(Math.min(1, Math.max(0, next)) * 100);
    if (value !== position) onChange(value);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    drag.current = { y: event.clientY, place };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    set(drag.current.place + (drag.current.y - event.clientY) / (event.currentTarget.clientHeight * 0.6));
  };
  const end = () => {
    drag.current = null;
  };
  const key = (event: KeyboardEvent) => {
    const by = { ArrowUp: 0.05, ArrowRight: 0.05, ArrowDown: -0.05, ArrowLeft: -0.05 }[event.key];
    if (by === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    set(place + by);
  };
  const percent = Math.round(place * 100);
  return (
    <div className="wah-pedal">
      <div
        className="wah-rocker"
        role="slider"
        tabIndex={0}
        aria-label={t('Wah position')}
        aria-orientation="vertical"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onKeyDown={key}
      >
        <small>{t('Toe (bright)')}</small>
        <WahRocker className="wah-drawing" place={place} />
        <small>{t('Heel (dull)')}</small>
      </div>
      <output>{percent} %</output>
      {own && (
        <button className="button subtle small" onClick={onReset}>
          <RotateCcw size={12} /> {t('As in scene 1')}
        </button>
      )}
    </div>
  );
}

/** The expression pedal that moves the wah: which one it is, and learning it. */
export function ExpressionPedalRow({
  expression,
}: {
  expression: ExpressionState & {
    /** MIDI devices connected now, and why there are none. */
    devices: string[];
    problem?: string;
  };
}) {
  const { pedal, learning, devices, problem } = expression;
  if (learning)
    return (
      <div className="wah-learn" role="status">
        <strong>{t('Move your pedal')}</strong>
        <ol>
          <li className={learning.toe ? 'done' : ''}>{t('from the heel all the way forward')}</li>
          <li>{t('all the way back to the heel, then leave it there')}</li>
        </ol>
        <small>
          {problem ||
            (devices.length
              ? t('Connected: {devices}', { devices: devices.join(', ') })
              : t('No MIDI device found. Plug one in; it is detected automatically.'))}
        </small>
        <button className="button subtle small" onClick={() => expression.onLearn(false)}>
          {t('Cancel')}
        </button>
      </div>
    );
  return (
    <div className="wah-expression">
      <div>
        <strong>{t('Expression pedal')}</strong>
        <small>
          {pedal
            ? t('CC {number} · channel {channel}', { number: pedal.controller, channel: pedal.channel })
            : t('None learned yet. Until then the rocker on the screen moves the wah.')}
        </small>
      </div>
      <button className="button subtle small" onClick={() => expression.onLearn(true)}>
        {pedal ? t('Learn again') : t('Learn')}
      </button>
      {pedal && (
        <>
          <button className="button subtle small" onClick={expression.onReverse}>
            {t('Swap heel and toe')}
          </button>
          <button className="button subtle small" onClick={expression.onRemove}>
            {t('Remove')}
          </button>
        </>
      )}
    </div>
  );
}
