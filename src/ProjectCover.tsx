import { useState } from 'react';
import { Music } from 'lucide-react';
import { fewerBars, tileBars, type ProjectLook } from './projectLooks';

/** A project's picture as a square tile; without one the outline of its recording. */
export function ProjectCover({ look, className = '' }: { look?: ProjectLook; className?: string }) {
  const [broken, setBroken] = useState('');
  const picture = look?.picture;
  return (
    <span className={`cover ${className}`.trim()} aria-hidden="true">
      {picture && picture !== broken ? (
        <img src={picture} alt="" decoding="async" draggable={false} onError={() => setBroken(picture)} />
      ) : look?.bars ? (
        <svg viewBox="0 0 48 48">
          {tileBars(look.bars, 9).map((height, i) => {
            const h = 3 + height * 25;
            return <rect key={i} x={6 + i * 4.1} y={24 - h / 2} width={2.4} height={h} rx={1.2} />;
          })}
        </svg>
      ) : (
        <Music />
      )}
    </span>
  );
}

/** The outline of a whole recording, with the passage last practised in colour. */
export function Outline({ look, count }: { look: ProjectLook; count: number }) {
  if (!look.bars) return null;
  const bars = fewerBars(look.bars, count);
  const { passage, duration } = look;
  const inside = (i: number) => {
    if (!passage || !duration) return false;
    const time = ((i + 0.5) / bars.length) * duration;
    // A short passage still colours the bar it lies in.
    const half = duration / bars.length / 2;
    return time + half > passage.start && time - half < passage.end;
  };
  return (
    <svg
      className="outline"
      viewBox={`0 0 ${bars.length * 5} 40`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {bars.map((height, i) => {
        const h = 3 + height * 35;
        return (
          <rect
            key={i}
            className={inside(i) ? 'on' : undefined}
            x={i * 5 + 1}
            y={20 - h / 2}
            width={3}
            height={h}
            rx={1.5}
          />
        );
      })}
    </svg>
  );
}
