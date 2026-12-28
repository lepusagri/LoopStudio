import { WahFace } from './WahEditor';
import type { BuiltinInfo, LinkSpec, ParamInfo } from './sound';

/** How many dials a pedal shows; the others are in its settings. */
const DIALS = 4;

/** A switch: a parameter from 0 to 1 without a unit. */
export const isSwitch = (param: ParamInfo) => param.min === 0 && param.max === 1 && !param.unit;

const point = (share: number, radius: number) => {
  const angle = ((share * 270 - 225) * Math.PI) / 180;
  return `${(30 + radius * Math.cos(angle)).toFixed(1)} ${(30 + radius * Math.sin(angle)).toFixed(1)}`;
};
const arc = (share: number) => `M${point(0, 25)}A25 25 0 ${share * 270 > 180 ? 1 : 0} 1 ${point(share, 25)}`;

function Dial({ share }: { share: number }) {
  return (
    <svg className="pedal-dial" viewBox="0 0 60 60">
      <path className="track" d={arc(1)} />
      <path className="value" d={arc(Math.max(0.002, share))} />
      <circle cx="30" cy="30" r="17" />
      <path className="needle" d={`M${point(share, 6)}L${point(share, 14)}`} />
    </svg>
  );
}

function Amp() {
  return (
    <svg className="pedal-amp" viewBox="0 0 112 84">
      <rect className="case" x="2" y="2" width="108" height="80" rx="8" />
      <rect className="cloth" x="9" y="9" width="94" height="40" rx="3" />
      {Array.from({ length: 11 }, (_, i) => (
        <path key={i} className="thread" d={`M${14 + i * 8.5} 11v36`} />
      ))}
      {[20, 38, 56, 74, 92].map((x) => (
        <g key={x}>
          <circle className="knob" cx={x} cy="65" r="6.5" />
          <path className="mark" d={`M${x} 65v-5`} />
        </g>
      ))}
    </svg>
  );
}

function Cabinet() {
  return (
    <svg className="pedal-cabinet" viewBox="0 0 90 90">
      <rect className="case" x="2" y="2" width="86" height="86" rx="8" />
      {[25, 65].flatMap((x) =>
        [25, 65].map((y) => (
          <g key={`${x} ${y}`}>
            <circle className="cone" cx={x} cy={y} r="17" />
            <circle className="cap" cx={x} cy={y} r="6" />
          </g>
        )),
      )}
    </svg>
  );
}

function Plug() {
  return (
    <svg className="pedal-plug" viewBox="0 0 60 60">
      <path d="M22 8v14M38 8v14M14 22h32v8a16 16 0 01-32 0zM30 46v10" />
    </svg>
  );
}

/** The upper half of a pedal: a drawing of amp, cabinet and wah, else the first dials as they are set. */
export function PedalFace({ link, info }: { link: LinkSpec; info: BuiltinInfo | undefined }) {
  const dials = info?.params.filter((param) => !isSwitch(param) && param.max > param.min).slice(0, DIALS);
  return (
    <span className="pedal-face" aria-hidden="true">
      {link.kind === 'nam' ? (
        <Amp />
      ) : link.kind === 'cabinet' ? (
        <Cabinet />
      ) : link.kind === 'wah' ? (
        <WahFace position={link.params?.position ?? 50} />
      ) : link.external ? (
        <Plug />
      ) : (
        dials?.map((param) => {
          const value = link.params?.[param.id] ?? param.default;
          const share = (value - param.min) / (param.max - param.min);
          return <Dial key={param.id} share={Math.min(1, Math.max(0, share))} />;
        })
      )}
    </span>
  );
}
