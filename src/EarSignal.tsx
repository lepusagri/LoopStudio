/** The guitar's signal over what was wanted, as a flight in 3D: pitch is height, level the land below. */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { EarGameState } from './earGameState';
import { isHeard, loudestOf, type SignalFrame, type Take } from './earTake';
import type { WorldName } from './earWorlds';
import { t } from './i18n';
import { painted, type HighGraphics } from './rockerGraphics';

const WANTED = '#f5a524',
  GUITAR = '#7df3ff';
/** A guitar whose strokes stay below this is hard to hear (dBFS). */
const QUIET = -50;
/** Seconds of the last sound shown while searching. */
const RECENT = 5;

/** How finely this computer can draw the high graphics (rockerHd/ladder.ts). */
let highStep = 0;

export function EarSignal({
  game,
  guitar,
  world,
  graphics,
}: {
  game: EarGameState;
  guitar: boolean;
  /** The level it flies through. */
  world: WorldName;
  graphics: Pick<HighGraphics, 'high' | 'attempt' | 'fail'>;
}) {
  const [failed, setFailed] = useState(false),
    [ready, setReady] = useState(false);
  const { high, attempt, fail } = graphics;
  const room = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  /** The pass looked at; null follows the newest. */
  const [chosen, setChosen] = useState<Take | null>(null);
  const finding = game.phase === 'find';
  const seen = game.takes.filter((take) => isHeard(take) || take === game.pass?.take);
  const take = finding
    ? null
    : ((game.pass ? game.pass.take : chosen && seen.includes(chosen) ? chosen : seen[seen.length - 1]) ??
      null);
  const at = take ? seen.indexOf(take) : -1;
  const shown = useRef(take);
  useEffect(() => {
    shown.current = take;
  });
  const drag = useRef<{ x: number; move: (pixels: number) => void }>({ x: 0, move: () => {} });
  useEffect(() => {
    let live = true,
      end = () => {};
    const give = (reason: unknown, pictures: number | null = null) => {
      if (!live) return;
      console.warn('The high graphics of the flight:', reason);
      fail(pictures);
    };
    void (async () => {
      const [{ createSignalScene }, , parts] = await Promise.all([
        import('./earSignalScene'),
        document.fonts?.load("700 64px 'Space Grotesk'").catch(() => []),
        high ? import('./earHd') : null,
      ]);
      if (parts) await painted();
      const sheet = canvas.current;
      if (!live || !sheet) return;
      const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const scene = createSignalScene(
        sheet,
        game,
        still,
        world,
        parts
          ? {
              parts,
              step: highStep,
              onStep: (to) => (highStep = to),
              onSlow: (pictures) => give('too slow', pictures),
            }
          : undefined,
      );
      const lost = () => give('context lost');
      if (parts) sheet.addEventListener('webglcontextlost', lost);
      let frame = 0;
      const draw = (now: number) => {
        frame = requestAnimationFrame(draw);
        scene.render(pictureOf(game, shown.current), now);
        setReady(true);
      };
      const free = room.current;
      const sized = new ResizeObserver(() => {
        if (free) {
          // The picture lies under everything: what is free of it is in the middle.
          const whole = sheet.getBoundingClientRect(),
            seen = free.getBoundingClientRect();
          const above = free.closest('.ear-view')?.querySelector('.ear-phase')?.getBoundingClientRect();
          // In a low window the flight also takes the room beside the line that is read.
          const top =
            above && seen.height < 260 && whole.width >= 600 ? Math.min(seen.top, above.bottom) : seen.top;
          scene.cover.top = Math.max(0, top - whole.top);
          scene.cover.bottom = Math.max(0, whole.bottom - seen.bottom);
        }
        scene.resize();
      });
      sized.observe(sheet);
      if (free) sized.observe(free);
      drag.current.move = scene.drag;
      frame = requestAnimationFrame(draw);
      end = () => {
        cancelAnimationFrame(frame);
        sized.disconnect();
        sheet.removeEventListener('webglcontextlost', lost);
        setReady(false);
        drag.current.move = () => {};
        scene.dispose();
      };
    })().catch((reason) => {
      if (high) return give(reason);
      console.error('Signal in 3D:', reason);
      if (live) setFailed(true);
    });
    return () => {
      live = false;
      end();
    };
  }, [game, world, high, attempt, fail]);
  return (
    <div className="ear-signal" ref={room}>
      {game.count > 0 && <strong className="rocker-count">{game.count}</strong>}
      <div
        className="ear-signal-box"
        onPointerDown={(event) => {
          drag.current.x = event.clientX;
        }}
        onPointerMove={(event) => {
          if (!event.buttons) return;
          drag.current.move(event.clientX - drag.current.x);
          drag.current.x = event.clientX;
        }}
      >
        <canvas
          key={high ? `high${attempt}` : 'simple'}
          ref={canvas}
          role="img"
          aria-label={t('Your signal over the wanted notes')}
        />
        {failed ? (
          <p className="rocker-wait">
            {t('The 3D view could not start on this device. The fretboard still works.')}
          </p>
        ) : (
          high && !ready && <p className="rocker-wait">{t('Preparing the graphics …')}</p>
        )}
      </div>
      <div className="ear-signal-foot">
        {!finding && seen.length > 0 && !game.pass && (
          <span className="ear-takes">
            <button
              type="button"
              className="ear-icon"
              aria-label={t('Earlier pass')}
              disabled={at <= 0}
              onClick={() => setChosen(seen[at - 1])}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            {t('Pass {n}', { n: take?.number ?? 0 })}
            <button
              type="button"
              className="ear-icon"
              aria-label={t('Later pass')}
              disabled={at >= seen.length - 1}
              onClick={() => setChosen(at + 1 === seen.length - 1 ? null : seen[at + 1])}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </span>
        )}
        <small>
          {!guitar ? (
            t('For your signal, set Answer with to Guitar.')
          ) : finding ? (
            t(
              'The rings show about how high the next note lies. Your pitch is the ship: once it is in, they light up.',
            )
          ) : (
            <>
              <b style={{ color: WANTED }}>{t('Wanted')}</b> ·{' '}
              <b style={{ color: GUITAR }}>{t('Your guitar')}</b>
              {' · '}
              {t('Every gate is the start of a note: your ship should pass it in time.')}
              {take && !game.pass && take.levels.length > 0 && loudestOf(take) < QUIET && (
                <> {t('Your signal is very quiet: turn up the input if you can.')}</>
              )}
            </>
          )}
        </small>
      </div>
    </div>
  );
}

function pictureOf(game: EarGameState, take: Take | null): SignalFrame {
  const clock = performance.now();
  if (game.phase === 'find')
    return { take: game.recent, from: clock / 1000 - RECENT, to: clock / 1000, now: null };
  const { notes } = game,
    last = notes[notes.length - 1];
  const speed = take?.speed ?? game.tempo.tempo / 100;
  const from = notes[0].time - 0.5 * speed,
    to = last.time + last.duration + 0.3 * speed;
  const time = take && take === game.pass?.take ? game.timeAt(clock - game.lag) : null;
  return {
    take: take ?? { ...game.recent, notes, speed, window: 0, levels: [], pitch: [], strokes: [] },
    from,
    to,
    now: time,
  };
}
