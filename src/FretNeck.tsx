import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Spot } from './soloPosition';
import { t } from './i18n';

const MARKS = [3, 5, 7, 9, 15, 17, 19, 21];
export const placeKey = (spot: Spot) => `${spot.string}-${spot.fret}`;

type NeckProps = {
  strings: string[];
  from: number;
  to: number;
  leftHanded: boolean;
  zone: { from: number; to: number } | null;
  /** The shapes or boxes along the whole neck, below it. */
  strip: { from: number; to: number; name: string; hit: boolean }[];
  /** What the picture shows, for screen readers. */
  title?: string;
  children: (draw: (spot: Spot, label: string, className: string) => ReactNode) => ReactNode;
};

/** The neck, drawn at its size on the screen so that the labels stay readable. */
export function Neck({ strings, from, to, leftHanded, zone, strip, title, children }: NeckProps) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 700, low: false });
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth || 700, low: window.innerHeight < 520 });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const { width, low } = size;
  const LEFT = 30;
  const count = to - from + 1,
    fretWidth = (width - LEFT - 4) / count,
    gap = low ? 22 : Math.min(38, Math.max(30, width / 22)),
    top = gap / 2 + 4,
    bottom = top + gap * (strings.length - 1) + gap / 2,
    height = bottom + 22,
    radius = Math.min(gap * 0.44, fretWidth * 0.46, 18);
  const x = (fret: number) => LEFT + ((leftHanded ? to - fret : fret - from) + 0.5) * fretWidth;
  const y = (string: number) => top + string * gap;
  const wire = (fret: number) => x(fret) + ((leftHanded ? -1 : 1) * fretWidth) / 2;
  const middle = (strings.length - 1) / 2;
  const frets = Array.from({ length: count }, (_, i) => from + i);
  const draw = (spot: Spot, label: string, className: string) => {
    const r = className.includes('now') ? Math.min(radius * 1.16, gap * 0.5) : radius;
    return (
      <g
        key={`${className.split(' ')[0] === 'next' ? 'next' : 'at'}-${placeKey(spot)}`}
        className={`fret-dot ${className}`}
        data-string={spot.string + 1}
        data-fret={spot.fret}
      >
        {className.includes('now') && (
          <circle className="ring" cx={x(spot.fret)} cy={y(spot.string)} r={r + 3} />
        )}
        <circle cx={x(spot.fret)} cy={y(spot.string)} r={r} />
        <text x={x(spot.fret)} y={y(spot.string) + r * 0.36} fontSize={r * (label.length > 2 ? 0.8 : 1)}>
          {label}
        </text>
      </g>
    );
  };
  const last = Math.max(17, ...strip.filter((item) => item.hit).map((item) => item.to));
  const place = (item: { from: number; to: number }) => {
    const start = (item.from / (last + 1)) * 100,
      length = ((Math.min(last, item.to) - item.from + 1) / (last + 1)) * 100;
    return { [leftHanded ? 'right' : 'left']: `${start}%`, width: `${length}%` };
  };
  const zoneFrom = zone ? Math.max(from, zone.from) : 0,
    zoneTo = zone ? Math.min(to, zone.to) : -1;
  return (
    <div className="fret-neck" ref={box}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ height }}
        role="img"
        aria-label={title ?? t('Fretboard with the notes of the bar, frets {from} to {to}', { from, to })}
      >
        <rect
          className="wood"
          x={LEFT}
          y={top - gap / 2}
          width={width - LEFT - 4}
          height={bottom - top + gap / 2}
          rx={6}
        />
        {zoneTo >= zoneFrom && (
          <rect
            className="zone"
            x={Math.min(x(zoneFrom), x(zoneTo)) - fretWidth / 2}
            y={top - gap / 2}
            width={(zoneTo - zoneFrom + 1) * fretWidth}
            height={bottom - top + gap / 2}
          />
        )}
        {frets.map((fret) => (
          <g key={fret}>
            {MARKS.includes(fret) && <circle className="mark" cx={x(fret)} cy={y(middle)} r={5} />}
            {fret % 12 === 0 && fret > 0 && (
              <>
                <circle className="mark" cx={x(fret)} cy={y(middle - 1)} r={5} />
                <circle className="mark" cx={x(fret)} cy={y(middle + 1)} r={5} />
              </>
            )}
            <line
              className={fret === 0 ? 'nut' : 'wire'}
              x1={wire(fret)}
              x2={wire(fret)}
              y1={top - gap / 2}
              y2={bottom}
            />
            <text className="number" x={x(fret)} y={height - 4}>
              {fret}
            </text>
          </g>
        ))}
        {from === 1 && (
          <line
            className="nut"
            x1={x(1) + ((leftHanded ? 1 : -1) * fretWidth) / 2}
            x2={x(1) + ((leftHanded ? 1 : -1) * fretWidth) / 2}
            y1={top - gap / 2}
            y2={bottom}
          />
        )}
        {strings.map((name, string) => (
          <g key={string}>
            <line
              className="string"
              x1={LEFT}
              x2={width - 4}
              y1={y(string)}
              y2={y(string)}
              strokeWidth={0.8 + string * 0.3}
            />
            <text className="open" x={2} y={y(string) + 5}>
              {name}
            </text>
          </g>
        ))}
        {children(draw)}
      </svg>
      {strip.length > 0 && !low && (
        <div className="fret-strip" aria-hidden="true">
          {strip
            .filter((item) => item.from <= last)
            .map((item, i) => (
              <span
                key={`${item.name}-${item.from}`}
                className={item.hit ? 'hit' : ''}
                style={{ ...place(item), top: i % 2 ? 22 : 0 }}
              >
                {item.name}
              </span>
            ))}
        </div>
      )}
    </div>
  );
}
