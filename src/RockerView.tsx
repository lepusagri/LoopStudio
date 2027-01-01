import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, Gamepad2, SlidersHorizontal, X } from 'lucide-react';
import { createEarSound } from './earAudio';
import { Choice, SoloPicker, useEarSolo, type EarGameProps } from './EarGame';
import { earSource, loadEarPrefs, saveEarPrefs, type EarPrefs } from './earPrefs';
import { t } from './i18n';
import { loadInstrumentSettings } from './InstrumentView';
import { useKeepAwake } from './keepAwake';
import { noteName } from './music';
import {
  loadReached,
  loadRockerPrefs,
  saveReached,
  saveRockerPrefs,
  TEMPOS,
  type RockerPrefs,
} from './rockerPrefs';
import { createRockerScene, type RockerScene } from './rockerScene';
import type { Quality } from './rockerScene3d';
import { RockerGame, type Move, type RockerOptions } from './rockerState';
import type { ScoreDocument } from './ScoreStudio';
import { loadFretboardPrefs } from './SoloFretboard';
import type { Spot } from './soloPosition';
import { useGuitarNotes } from './useGuitarNotes';

const spotAt = (key: string): Spot => {
  const [string, fret] = key.split('-').map(Number);
  return { string, fret };
};

/** Opens the jump game from the practice view; hidden where there is no solo. */
export function RockerChip({
  doc,
  track,
  onOpen,
}: {
  doc: ScoreDocument;
  track: number;
  onOpen: () => void;
}) {
  const source = useMemo(() => earSource(doc, track), [doc, track]);
  if (!source) return null;
  return (
    <button
      type="button"
      className="solo-chip"
      title={t('Jump through the solo: every right note is a jump')}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
    >
      <Gamepad2 size={16} aria-hidden="true" />
      <span>{t('Jump game')}</span>
    </button>
  );
}

const optionsOf = (ear: EarPrefs, own: RockerPrefs): RockerOptions => ({
  length: ear.length,
  level: ear.level,
  answer: ear.answer,
  accuracy: ear.accuracy,
  guitar: ear.guitar,
  delay: ear.delay,
  ...own,
});

/** Over the whole window: a rocker jumps from note to note of a solo. */
export function RockerView({ doc, track, engine, guitar, guitarInput, onClose }: EarGameProps) {
  const [chosen, setChosen] = useState<string | null>(null);
  const [ear, setEar] = useState<EarPrefs>(() => {
    const saved = loadEarPrefs();
    return guitar ? saved : { ...saved, answer: 'tap' };
  });
  const [own, setOwn] = useState(loadRockerPrefs);
  const [made, setGame] = useState<RockerGame | null>(null);
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const [settings, setSettings] = useState(false);
  const { source, section, solo, retuned, hint } = useEarSolo(doc, track, chosen, ear.tuning);
  const game = made?.solo === solo ? made : null;
  const scene = useRef<RockerScene | null>(null);
  const current = useRef({ ear, own, game, settings, onClose });
  useEffect(() => {
    current.current = { ear, own, game, settings, onClose };
  });
  useKeepAwake(true);

  const docId = doc.id,
    sectionId = section?.id;
  useEffect(() => {
    if (!solo?.notes.length) return;
    const soloId = `${docId}|${sectionId}`;
    const { ear, own } = current.current;
    const next: RockerGame = new RockerGame(
      solo,
      optionsOf(ear, own),
      createEarSound(),
      redraw,
      (move: Move) => scene.current?.move(move),
      0,
      (piece) => saveReached(soloId, next.edge(piece)),
    );
    const reached = loadReached(soloId);
    if (reached > 0 && reached < solo.notes.length) next.goTo(next.pieceOf(reached));
    setGame(next);
    return () => next.dispose();
  }, [solo, docId, sectionId]);

  const change = useCallback((part: Partial<EarPrefs & RockerPrefs>) => {
    const { mode, back, tempo, land, ...shared } = part;
    const before = current.current;
    const own = {
      mode: mode ?? before.own.mode,
      back: back ?? before.own.back,
      tempo: tempo ?? before.own.tempo,
      land: land ?? before.own.land,
    };
    const ear = { ...before.ear, ...shared };
    saveRockerPrefs(own);
    saveEarPrefs(ear);
    setOwn(own);
    setEar(ear);
    current.current = { ...before, own, ear };
    before.game?.setOptions(optionsOf(ear, own));
  }, []);

  // The keys belong to the game; the player behind it must not hear them.
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.stopPropagation();
      const { game, settings, onClose } = current.current;
      const target = event.target instanceof Element ? event.target : null;
      const key = target?.closest<SVGGElement>('g[data-spot]')?.dataset.spot;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (settings) setSettings(false);
        else onClose();
      } else if (event.key === ' ' && game?.running && game.options.answer === 'tap') {
        event.preventDefault();
        if (!event.repeat) game.press(null, 0, true);
      } else if ((event.key === ' ' || event.key === 'Enter') && key) {
        event.preventDefault();
        if (!event.repeat) game?.press(spotAt(key), 0, true);
      } else if (event.key === ' ' && !target?.closest('button, select, input')) {
        event.preventDefault();
        if (!event.repeat && game && !settings) goOn(game);
      }
    };
    const release = (event: KeyboardEvent) => {
      const { game } = current.current;
      if (event.key === ' ' || event.key === 'Enter') {
        if (event.key === ' ' && game?.running) event.preventDefault();
        game?.release();
      }
      event.stopPropagation();
    };
    const pull = (event: PointerEvent) => current.current.game?.pull(event.clientY);
    const letGo = () => current.current.game?.release();
    window.addEventListener('keydown', press, true);
    window.addEventListener('keyup', release, true);
    window.addEventListener('pointermove', pull);
    window.addEventListener('pointerup', letGo);
    window.addEventListener('pointercancel', letGo);
    window.addEventListener('blur', letGo);
    return () => {
      window.removeEventListener('keydown', press, true);
      window.removeEventListener('keyup', release, true);
      window.removeEventListener('pointermove', pull);
      window.removeEventListener('pointerup', letGo);
      window.removeEventListener('pointercancel', letGo);
      window.removeEventListener('blur', letGo);
    };
  }, []);

  const listening = ear.answer === 'guitar' && !!engine;
  const guitarError = useGuitarNotes(listening, guitarInput, {
    watch: (midi) => current.current.game?.watch(midi),
    hear: (note) => current.current.game?.hear(note),
  });

  const piece = game?.piece ?? 0;
  const calm = own.mode === 'calm';
  return (
    <div
      className={`ear-view rocker${game?.running ? ' ear-run' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={t('Jump game')}
    >
      <div className="rocker-main">
        <header className="ear-head">
          <button type="button" className="ear-icon" aria-label={t('Back')} onClick={onClose}>
            <ChevronLeft size={22} aria-hidden="true" />
          </button>
          <h2>{t('Jump game')}</h2>
          <SoloPicker doc={doc} sections={source?.sections} value={section?.id} onChange={setChosen} />
          <button
            type="button"
            className={`ear-icon${settings ? ' on' : ''}`}
            aria-expanded={settings}
            aria-label={t('Settings')}
            title={t('Settings')}
            onClick={() => {
              if (game?.playing) game.stop();
              setSettings(!settings);
            }}
          >
            <SlidersHorizontal size={20} aria-hidden="true" />
          </button>
        </header>
        <div className="rocker-bar">
          <Choice
            label={t('Way to play')}
            value={own.mode}
            options={[
              ['calm', t('At my pace')],
              ['beat', t('In time')],
            ]}
            onChange={(mode) => change({ mode })}
          />
          {!calm && (
            <select
              className="rocker-tempo"
              aria-label={t('Tempo')}
              value={own.tempo}
              onChange={(event) => change({ tempo: Number(event.target.value) })}
            >
              {TEMPOS.map((tempo) => (
                <option key={tempo} value={tempo}>
                  {tempo} %
                </option>
              ))}
            </select>
          )}
          {game && (
            <div className="rocker-piece" role="group" aria-label={t('Piece')}>
              <button
                type="button"
                className="ear-icon"
                aria-label={t('Previous piece')}
                disabled={piece === 0}
                onClick={() => game.goTo(piece - 1)}
              >
                <ChevronLeft size={20} aria-hidden="true" />
              </button>
              <span>{t('Piece {n} of {count}', { n: piece + 1, count: game.pieces })}</span>
              <button
                type="button"
                className="ear-icon"
                aria-label={t('Next piece')}
                disabled={piece === game.pieces - 1}
                onClick={() => game.goTo(piece + 1)}
              >
                <ChevronRight size={20} aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
        <div
          className="rocker-stage"
          onPointerDown={(event) => {
            if (!game?.running || ear.answer !== 'tap') return;
            event.preventDefault();
            game.press(null, event.clientY);
          }}
        >
          {game && <Picture key={`${docId}|${sectionId}|${game.cuts.join()}`} game={game} sceneRef={scene} />}
          {!!game?.count && <strong className="rocker-count">{game.count}</strong>}
        </div>
        <p className={`ear-say ${game?.message.tone ?? ''}`} role="status">
          {hint ||
            (listening || ear.answer === 'tap'
              ? game?.message.text
              : t('The audio engine is not running, so the guitar cannot be heard.'))}
        </p>
        {guitarError && <p className="ear-error">{guitarError}</p>}
      </div>
      <div className="rocker-neck">{game && <Neck game={game} />}</div>
      {game && (
        <div className="ear-play">
          {calm ? (
            <button
              type="button"
              disabled={game.phase !== 'turn' || game.hint}
              onClick={() => game.showHint()}
            >
              {t('Show note')}
            </button>
          ) : (
            <button
              type="button"
              disabled={game.playing || game.phase === 'done'}
              onClick={() => game.listen()}
            >
              {t('Listen')}
            </button>
          )}
          <button
            type="button"
            className="ear-go"
            disabled={game.phase === 'fall' || game.phase === 'clear'}
            onClick={(event) => {
              // The space bar jumps; it must not press this button again.
              event.currentTarget.blur();
              goOn(game);
            }}
          >
            {game.playing
              ? t('Stop')
              : game.phase === 'done'
                ? t('From the start')
                : calm
                  ? t('Listen')
                  : t('Off you go')}
          </button>
        </div>
      )}
      {settings && (
        <Settings
          ear={ear}
          own={own}
          guitar={guitar}
          byHand={!!solo?.cuts}
          retuned={retuned}
          change={change}
          onClose={() => setSettings(false)}
        />
      )}
    </div>
  );
}

/** What the large button does. */
function goOn(game: RockerGame) {
  if (game.playing) game.stop();
  else if (game.phase === 'done') game.restart();
  else if (game.phase === 'fall' || game.phase === 'clear') return;
  else if (game.options.mode === 'beat') game.play();
  else game.listen();
}

/** How finely this device could draw the last time; kept while the app runs. */
let fineness: Quality = 3;

function Picture({ game, sceneRef }: { game: RockerGame; sceneRef: { current: RockerScene | null } }) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = holder.current;
    if (!box) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let live = true,
      end = () => {};
    const show = (canvas: HTMLCanvasElement, made: RockerScene, dispose = () => {}) => {
      box.replaceChildren(canvas);
      sceneRef.current = made;
      const sized = new ResizeObserver(() => {
        made.resize();
        made.render(performance.now());
      });
      sized.observe(canvas);
      let frame = 0,
        busy = true,
        skipped = 0;
      const draw = (now: number) => {
        frame = requestAnimationFrame(draw);
        // Standing around needs no more than half of the pictures.
        if (!busy && ++skipped < 2 && !game.playing && game.phase !== 'fall' && game.phase !== 'hover')
          return;
        skipped = 0;
        busy = made.render(now).busy;
      };
      frame = requestAnimationFrame(draw);
      end = () => {
        cancelAnimationFrame(frame);
        sized.disconnect();
        if (sceneRef.current === made) sceneRef.current = null;
        dispose();
      };
    };
    const flat = () => {
      const canvas = document.createElement('canvas');
      if (live && canvas.getContext('2d')) show(canvas, createRockerScene(canvas, game, { still }));
    };
    // three is large and only needed here; without WebGL the flat picture takes its place.
    void import('./rockerScene3d')
      .then(({ createRockerScene3d }) => {
        if (!live) return;
        const canvas = document.createElement('canvas');
        const made = createRockerScene3d(canvas, game, {
          still,
          quality: fineness,
          onQuality: (to) => (fineness = to),
        });
        show(canvas, made, made.dispose);
      })
      .catch((error: unknown) => {
        console.warn('The jump game cannot be shown in 3D', error);
        flat();
      });
    return () => {
      live = false;
      end();
    };
  }, [game, sceneRef]);
  return (
    <div
      ref={holder}
      className="rocker-picture"
      role="img"
      aria-label={t('A rocker with an electric guitar jumps between amplifiers')}
    />
  );
}

/** The part of the neck with the notes it could be: press one, and pull it up for a bend. */
function Neck({ game }: { game: RockerGame }) {
  const box = useRef<HTMLDivElement>(null);
  const [W, setWidth] = useState(600);
  useEffect(() => {
    if (!box.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(200, entry.contentRect.width)));
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);
  const leftHanded = useMemo(
    () => loadInstrumentSettings().leftHanded || loadFretboardPrefs().leftHanded,
    [],
  );
  const { place, solo, wanted } = game,
    count = solo.strings.length;
  const from = Math.max(0, place.from - 1),
    to = place.to + 1,
    LEFT = 24,
    wide = (W - LEFT - 2) / (to - from + 1),
    gap = W < 500 ? 34 : 36,
    H = gap * count + 22,
    radius = Math.min(14, wide * 0.42);
  const x = (fret: number) => LEFT + ((leftHanded ? to - fret : fret - from) + 0.5) * wide;
  const y = (string: number) => (string + 0.5) * gap;
  const middle = (count - 1) / 2;
  const hint = game.hint && wanted ? `${wanted.string}-${wanted.fret}` : '';
  return (
    <div ref={box}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        height={H}
        role="group"
        aria-label={t('Fretboard with the possible notes')}
        onPointerDown={(event) => {
          const spot = (event.target as Element).closest<SVGGElement>('g[data-spot]')?.dataset.spot;
          if (!spot && !game.running) return;
          event.preventDefault();
          game.press(spot ? spotAt(spot) : null, event.clientY);
        }}
      >
        <rect x={LEFT} y={0} width={W - LEFT - 2} height={gap * count} rx={6} fill="#241d19" />
        <rect
          x={Math.min(x(place.from), x(place.to)) - wide / 2}
          y={0}
          width={(place.to - place.from + 1) * wide}
          height={gap * count}
          fill="#ffffff14"
        />
        {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((fret) => (
          <g key={fret}>
            {[3, 5, 7, 9, 15, 17, 19, 21].includes(fret) && (
              <circle cx={x(fret)} cy={y(middle)} r={5} fill="#574a42" />
            )}
            {(fret === 12 || fret === 24) &&
              [middle - 1, middle + 1].map((row) => (
                <circle key={row} cx={x(fret)} cy={y(row)} r={5} fill="#574a42" />
              ))}
            <path
              d={`M${x(fret) + ((leftHanded ? -1 : 1) * wide) / 2} 0v${gap * count}`}
              stroke={fret === 0 ? '#e8e0d0' : '#7d736b'}
              strokeWidth={fret === 0 ? 5 : 2}
            />
            <text className="ear-fret" x={x(fret)} y={H - 4}>
              {fret}
            </text>
          </g>
        ))}
        {solo.strings.map((open, string) => (
          <g key={string}>
            <path d={`M${LEFT} ${y(string)}H${W - 2}`} stroke="#a9a39b" strokeWidth={0.9 + string * 0.35} />
            <text className="ear-string" x={2} y={y(string) + 5}>
              {noteName(open)}
            </text>
          </g>
        ))}
        {place.choices.map((spot) => {
          const key = `${spot.string}-${spot.fret}`;
          return (
            <g
              key={key}
              className={`ear-spot${key === hint ? ' rocker-next' : ''}`}
              data-spot={key}
              tabIndex={0}
              role="button"
              aria-label={t('{string} string, fret {fret}', {
                string: noteName(solo.strings[spot.string]),
                fret: spot.fret,
              })}
            >
              <rect
                x={x(spot.fret) - wide / 2}
                y={y(spot.string) - gap / 2}
                width={wide}
                height={gap}
                fill="transparent"
              />
              <circle className="ear-dot" cx={x(spot.fret)} cy={y(spot.string)} r={radius} />
              {game.isRoot(spot) && (
                <circle className="ear-root" cx={x(spot.fret)} cy={y(spot.string)} r={4} />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function Settings({
  ear,
  own,
  guitar,
  byHand,
  retuned,
  change,
  onClose,
}: {
  ear: EarPrefs;
  own: RockerPrefs;
  guitar: boolean;
  byHand: boolean;
  retuned: boolean;
  change: (part: Partial<EarPrefs & RockerPrefs>) => void;
  onClose: () => void;
}) {
  const row = (label: string, control: ReactNode) => (
    <div className="ear-row">
      <span>{label}</span>
      {control}
    </div>
  );
  return (
    <div className="ear-shade" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <section className="ear-settings" aria-label={t('Settings')}>
        <header>
          <h3>{t('Settings')}</h3>
          <button type="button" className="ear-icon" aria-label={t('Close')} onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        {row(
          t('Answer with'),
          <Choice
            label={t('Answer with')}
            value={ear.answer}
            options={[
              ['tap', t('Tapping')],
              ['guitar', t('Guitar')],
            ]}
            disabled={!guitar}
            onChange={(answer) => change({ answer })}
          />,
        )}
        <p>
          {!guitar
            ? t('The guitar can only be heard in the installed app, not in the browser.')
            : ear.answer === 'guitar'
              ? t('LoopStudio listens to the guitar input. With a microphone, wear headphones.')
              : t('In time only the moment counts: tap anywhere on the neck or press the space bar.')}
        </p>
        {row(
          t('After a wrong note'),
          <Choice
            label={t('After a wrong note')}
            value={own.back}
            options={[
              ['one', t('One jump back')],
              ['piece', t('Piece')],
              ['solo', t('Solo')],
            ]}
            onChange={(back) => change({ back })}
          />,
        )}
        <p>{t('The rocker tumbles back by one jump, to the start of the piece or of the whole solo.')}</p>
        {row(
          t('Game level'),
          <Choice
            label={t('Game level')}
            value={own.land}
            options={[
              ['change', t('In turn')],
              ['canyon', t('Canyon')],
              ['lava', t('Volcano')],
              ['night', t('Festival')],
            ]}
            onChange={(land) => change({ land })}
          />,
        )}
        <p>{t('In turn, every piece of the solo lies in another world.')}</p>
        <h4>{t('The same as in Solo by ear')}</h4>
        {retuned &&
          row(
            t('Tuning of the guitar'),
            <Choice
              label={t('Tuning of the guitar')}
              value={ear.tuning}
              options={[
                ['standard', t('E standard')],
                ['written', t('As in the notes')],
              ]}
              onChange={(tuning) => change({ tuning })}
            />,
          )}
        {row(
          t('Length of the pieces'),
          <Choice
            label={t('Length of the pieces')}
            value={ear.length}
            options={[
              ['short', t('Short')],
              ['medium', t('Medium')],
              ['long', t('Long')],
            ]}
            disabled={byHand}
            onChange={(length) => change({ length })}
          />,
        )}
        {byHand && <p>{t('The pieces of this solo were set by hand when preparing it.')}</p>}
        {row(
          t('Notes to choose from'),
          <Choice
            label={t('Notes to choose from')}
            value={ear.level}
            options={[
              ['easy', t('Few')],
              ['medium', t('The box')],
              ['hard', t('Every fret')],
            ]}
            onChange={(level) => change({ level })}
          />,
        )}
        {row(
          t('Sound of the guitar'),
          <Choice
            label={t('Sound of the guitar')}
            value={ear.guitar}
            options={[
              ['crunch', t('Crunch')],
              ['lead', t('Distorted')],
              ['clean', t('Clean')],
            ]}
            onChange={(guitar) => change({ guitar })}
          />,
        )}
        {row(
          t('Accuracy'),
          <Choice
            label={t('Accuracy')}
            value={ear.accuracy}
            options={[
              ['loose', t('Loose')],
              ['normal', t('Normal')],
              ['strict', t('Strict')],
            ]}
            onChange={(accuracy) => change({ accuracy })}
          />,
        )}
        <p>
          {t(
            'When loose, one note in four may be missed in time, and a bend need not get all the way up. The delay of the strokes is measured in Solo by ear.',
          )}
        </p>
      </section>
    </div>
  );
}
