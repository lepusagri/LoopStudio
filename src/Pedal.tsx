import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { forgetPedalPlace, usePedalPlace } from './expressionPedal';
import { formatValue, knobShare, knobValue } from './knobValue';
import { KNOB_STEPS, pedalLook, pedalParams, ROCKER_STEPS, type PedalLook, type Place } from './pedalLooks';
import { nativeText, shiftLabel, type BuiltinInfo, type LinkSpec, type ParamInfo } from './sound';

/** Moving this far, in px, turns a knob from one end to the other. */
const KNOB_WAY = 160;
/** The way of the wah's rocker, as a share of its height. */
const ROCKER_WAY = 0.6;

const at = ([x, y]: Place): CSSProperties => ({ left: `${x}%`, top: `${y}%` });
/** Picture `share` (0 to 1) of a strip with `steps` pictures side by side. */
const frame = (share: number, steps: number) => `${(Math.round(share * (steps - 1)) / (steps - 1)) * 100}% 0`;

/** Moving a part up and down with mouse or finger: `onMove` hears how far up from the start, in px. */
function useLift(onStart: () => void, onMove: (up: number, fine: boolean) => void) {
  const start = useRef<number | null>(null);
  const [held, setHeld] = useState(false);
  const end = () => {
    start.current = null;
    setHeld(false);
  };
  return {
    held,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        start.current = event.clientY;
        event.currentTarget.setPointerCapture(event.pointerId);
        setHeld(true);
        onStart();
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        if (start.current !== null) onMove(start.current - event.clientY, event.shiftKey);
      },
      onPointerUp: end,
      onPointerCancel: end,
    },
  };
}

type Turning = {
  /** A new value from a knob, a slider or the rocker. */
  onParam: (id: string, value: number) => void;
  /** A part was taken hold of. */
  onHold: () => void;
};

/**
 * One knob or slider. The settings below the chain have the same dials for keyboard and screen
 * readers, so these are for mouse and finger only.
 */
function PedalKnob({
  look,
  place,
  param,
  value,
  turning,
}: {
  look: PedalLook;
  place: Place;
  param: ParamInfo;
  value: number;
  turning?: Turning;
}) {
  const element = useRef<HTMLSpanElement | null>(null);
  const from = useRef(value);
  const share = knobShare(param, value);
  const { travel } = look;
  const lift = useLift(
    () => {
      from.current = value;
      turning?.onHold();
    },
    (up, fine) => {
      const art = element.current?.parentElement;
      const way = travel && art ? (art.clientHeight * (travel[1] - travel[0])) / 100 : KNOB_WAY;
      const next = knobValue(param, from.current + (up / way) * (param.max - param.min) * (fine ? 0.2 : 1));
      if (next !== value) turning?.onParam(param.id, next);
    },
  );
  const [x, y] = place;
  return (
    <>
      <span
        ref={element}
        className={travel ? 'pedal-slider' : 'pedal-knob'}
        style={
          travel
            ? at([x, travel[1] + (travel[0] - travel[1]) * share])
            : {
                ...at(place),
                backgroundImage: `url(${look.knob})`,
                backgroundPosition: frame(share, KNOB_STEPS),
              }
        }
        {...(turning && {
          ...lift.handlers,
          onDoubleClick: () => turning.onParam(param.id, param.default),
        })}
      />
      {lift.held && (
        <span className="pedal-value" style={at([x, (travel ? travel[0] : y) - 10])}>
          {nativeText(param.name)} {formatValue(param, value)}
        </span>
      )}
    </>
  );
}

/** The wah's body with its rocker, which follows the expression pedal and can be moved here too. */
function WahBody({ look, link, turning }: { look: PedalLook; link: LinkSpec; turning?: Turning }) {
  const pedal = usePedalPlace();
  const position = link.params?.position ?? 50;
  const place = pedal ?? position / 100;
  const rocker = useRef<HTMLSpanElement | null>(null);
  const from = useRef(place);
  const lift = useLift(
    () => {
      from.current = place;
      turning?.onHold();
    },
    (up) => {
      const way = (rocker.current?.clientHeight ?? KNOB_WAY) * ROCKER_WAY;
      const next = Math.round(Math.min(1, Math.max(0, from.current + up / way)) * 100);
      if (next === Math.round(place * 100)) return;
      forgetPedalPlace();
      turning?.onParam('position', next);
    },
  );
  // With the auto-wah the playing moves it, not the rocker.
  const auto = (link.params?.auto ?? 0) >= 0.5;
  return (
    <>
      <span
        className="pedal-body wah"
        style={{ backgroundImage: `url(${look.body})`, backgroundPosition: frame(place, ROCKER_STEPS) }}
      />
      {turning && !auto && <span ref={rocker} className="pedal-rocker" {...lift.handlers} />}
      {lift.held && (
        <span className="pedal-value" style={at([50, 4])}>
          {Math.round(place * 100)} %
        </span>
      )}
    </>
  );
}

/**
 * An effect as a foot pedal: its rendered body, the knobs as they are set and the light.
 * `turning` makes knobs and rocker movable; `foot` is the switch lying on it, `children` the label.
 */
export function Pedal({
  link,
  info,
  turning,
  foot,
  children,
}: {
  link: LinkSpec;
  info: BuiltinInfo | undefined;
  turning?: Turning;
  foot?: ReactNode;
  children?: ReactNode;
}) {
  const look = pedalLook(link);
  return (
    <span className={turning ? 'pedal' : 'pedal still'}>
      <span className="pedal-parts" aria-hidden="true">
        {link.kind === 'wah' ? (
          <WahBody look={look} link={link} turning={turning} />
        ) : (
          <span className="pedal-body" style={{ backgroundImage: `url(${look.body})` }} />
        )}
        {link.kind === 'pitch' && (
          <span className="pedal-screen">{shiftLabel(link.params?.semitones ?? 0)}</span>
        )}
        {pedalParams(look, info).map((param, i) => (
          <PedalKnob
            key={param.id}
            look={look}
            place={look.knobs[i]}
            param={param}
            value={link.params?.[param.id] ?? param.default}
            turning={turning}
          />
        ))}
      </span>
      <span className={link.bypass ? 'pedal-light' : 'pedal-light on'} style={at(look.led)} />
      {children && (
        <span className="pedal-label" style={{ top: `${look.label}%` }}>
          {children}
        </span>
      )}
      {foot && (
        <span
          className={look.foot ? 'pedal-foot' : 'pedal-foot plate'}
          style={look.foot ? at(look.foot) : undefined}
        >
          {foot}
        </span>
      )}
      {!foot && look.foot && <span className="pedal-foot" style={at(look.foot)} />}
    </span>
  );
}
