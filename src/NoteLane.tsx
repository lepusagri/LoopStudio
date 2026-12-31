import { useEffect, useMemo, useRef, useState } from 'react';
import type { ScoreDocument } from './ScoreStudio';
import { assignFingerings } from './fingering';
import { parseGuitarPro } from './guitarPro';
import type { Note } from './music';
import { buildLane, createSmoothTime, SPACINGS, type Lane } from './laneData';
import type { PlaybackClock } from './playbackClock';
import { scoreBars } from './ScoreSongSync';
import { sectionTimes, type SoloSection } from './soloSections';
import { t } from './i18n';

const parsed = new WeakMap<ArrayBuffer, Promise<Note[]>>();
/** The notes of the Guitar Pro file with their techniques, which the score document leaves out. */
function writtenNotes(gp: ArrayBuffer): Promise<Note[]> {
  let pending = parsed.get(gp);
  if (!pending) {
    pending = parseGuitarPro(gp, { techniques: true }).then((score) => score.notes);
    parsed.set(gp, pending);
    pending.catch(() => parsed.delete(gp));
  }
  return pending;
}

const placedNotes = new WeakMap<ScoreDocument, Map<number, Promise<Note[]>>>();
/** One track's notes with string and fret: as written, else worked out by the fingering model. */
export function trackNotes(doc: ScoreDocument, track: number): Promise<Note[]> {
  const known = placedNotes.get(doc) ?? new Map<number, Promise<Note[]>>();
  placedNotes.set(doc, known);
  let pending = known.get(track);
  if (!pending) {
    pending = (async () => {
      const all = doc.gp && !doc.edited ? await writtenNotes(doc.gp) : doc.notes;
      const own = all.filter((note) => note.track === track);
      if (!own.length || own.some((note) => note.position)) return own;
      return (await assignFingerings(own)).notes;
    })();
    known.set(track, pending);
    pending.catch(() => known.delete(track));
  }
  return pending;
}

type Props = {
  doc: ScoreDocument;
  track: number;
  /** Solos taken over from another track: that track's notes stand in for the own ones there. */
  solo: { track: number; sections: SoloSection[] } | null;
  clock: PlaybackClock;
  toScore: (time: number) => number;
  lowOnTop: boolean;
  leftHanded: boolean;
  /** Room between the blocks, an index of SPACINGS. */
  spacing: number;
};

/** The own track as blocks that travel down a 3D neck and land on the coloured strings. */
export function NoteLane({ doc, track, solo, clock, toScore, lowOnTop, leftHanded, spacing }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [lane, setLane] = useState<Lane | null>(null);
  const [error, setError] = useState('');
  const drums = doc.tracks.find((item) => item.id === track)?.percussion === true;
  // The sections come as a new list with every tick of the clock; their content decides.
  const soloKey = JSON.stringify(solo);

  useEffect(() => {
    let cancelled = false;
    if (drums) return;
    const taken = JSON.parse(soloKey) as Props['solo'];
    void (async () => {
      let notes = await trackNotes(doc, track);
      if (taken?.sections.length) {
        const ranges = taken.sections.map((section) => sectionTimes(doc, section));
        const within = (note: Note) =>
          ranges.some((range) => note.time >= range.start - 0.01 && note.time < range.end - 0.01);
        const lead = await trackNotes(doc, taken.track);
        notes = [...notes.filter((note) => !within(note)), ...lead.filter(within)];
      }
      if (cancelled) return;
      setError('');
      setLane(buildLane(notes, scoreBars(doc), doc.duration, doc.meter?.numerator ?? 4));
    })().catch((reason) => {
      if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => {
      cancelled = true;
    };
  }, [doc, track, drums, soloKey]);

  const score = useRef(toScore);
  useEffect(() => {
    score.current = toScore;
  }, [toScore]);

  const empty = useMemo(() => !!lane && !lane.bars.some((bar) => bar.notes.length), [lane]);
  useEffect(() => {
    const element = canvas.current;
    if (!element || !lane || empty) return;
    let frame = 0;
    let stop = () => {};
    let cancelled = false;
    void (async () => {
      const [{ createLaneScene }] = await Promise.all([
        import('./laneScene'),
        // Without the font the numbers are drawn in the system's.
        document.fonts?.load("700 78px 'Space Grotesk'").catch(() => []),
      ]);
      if (cancelled) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const scene = createLaneScene(element, lane, { lowOnTop, leftHanded, speed: SPACINGS[spacing], still });
      const smooth = createSmoothTime();
      let drawn = NaN;
      let rest = 0;
      const wake = () => {
        rest = 0;
      };
      const sized = new ResizeObserver(() => {
        scene.resize();
        wake();
      });
      sized.observe(element);
      const draw = (now: number) => {
        frame = requestAnimationFrame(draw);
        const time = smooth(score.current(clock.get()), now);
        if (time !== drawn) wake();
        // Nothing to draw while paused: saves the battery between two attempts.
        if (rest > 3) return;
        drawn = time;
        rest = scene.render(time, now) ? 0 : rest + 1;
      };
      frame = requestAnimationFrame(draw);
      stop = () => {
        cancelAnimationFrame(frame);
        sized.disconnect();
        scene.dispose();
      };
    })().catch((reason) => {
      console.error('Note lane:', reason);
      const why = reason instanceof Error ? reason.message : String(reason);
      if (!cancelled) setError(`${t('The 3D view could not start on this device.')} (${why})`);
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [lane, empty, clock, lowOnTop, leftHanded, spacing]);

  const hint = drums
    ? t('Drum tracks have no strings. Please choose another track.')
    : error ||
      (!lane ? t('Preparing the note lane …') : empty ? t('This track has no notes for the strings.') : '');
  return (
    <div className="note-lane">
      <canvas
        ref={canvas}
        role="img"
        aria-label={t('Note lane: blocks travel towards the coloured strings')}
      />
      {hint && (
        <p className="instrument-hint note-lane-hint" role="status">
          {hint}
        </p>
      )}
      {!!lane?.missing && !empty && (
        <p className="note-lane-missing">
          {t('{n} notes without a string are left out', { n: lane.missing })}
        </p>
      )}
    </div>
  );
}

/** The song at a glance: how busy each bar is, and where the playback stands. A tap jumps there. */
export function LaneMap({
  doc,
  track,
  progress,
  onSeek,
}: {
  doc: ScoreDocument;
  track: number;
  progress: number;
  onSeek: (scoreTime: number) => void;
}) {
  const cells = useMemo(() => {
    const bars = scoreBars(doc);
    if (!bars.length || !(doc.duration > 0)) return [];
    const times = doc.notes.filter((note) => note.track === track).map((note) => note.time);
    times.sort((a, b) => a - b);
    let at = 0;
    const counted = bars.map((bar, i) => {
      const end = bars[i + 1]?.time ?? doc.duration;
      while (at < times.length && times[at] < bar.time - 0.01) at++;
      const first = at;
      while (at < times.length && times[at] < end - 0.01) at++;
      return { left: bar.time / doc.duration, width: (end - bar.time) / doc.duration, count: at - first };
    });
    const most = Math.max(1, ...counted.map((bar) => bar.count));
    return counted.map((bar) => ({ ...bar, height: bar.count ? 0.2 + (0.8 * bar.count) / most : 0.05 }));
  }, [doc, track]);
  return (
    <button
      className="lane-map"
      aria-label={t('Song overview: tap to jump')}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        // A press by keyboard has no place on the bar.
        if (event.detail && box.width) onSeek(((event.clientX - box.left) / box.width) * doc.duration);
      }}
    >
      {cells.map((cell, i) => (
        <span
          key={i}
          className={cell.left < progress ? 'past' : ''}
          style={{
            left: `${cell.left * 100}%`,
            width: `calc(${cell.width * 100}% - 1px)`,
            height: `${cell.height * 100}%`,
          }}
        />
      ))}
      <i style={{ left: `${progress * 100}%` }} />
    </button>
  );
}
