import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronDown, ChevronLeft } from 'lucide-react';
import { EarGame, type EarGameProps } from './EarGame';
import { createBand, songKind, type Song } from './earBand';
import type { GameKind } from './earPrefs';
import { SOLO_COLOR, stripRows, type GamePassage } from './games';
import { formatTime } from './music';
import { RockerView } from './RockerView';
import { t } from './i18n';

type Shared = Omit<EarGameProps, 'pitch' | 'band' | 'song' | 'passage' | 'slot' | 'onClose'>;

/** One of the two games that listen: they borrow the recording from the player. */
function Listening({
  kind,
  recording,
  onRelease,
  ...props
}: Shared &
  Pick<EarGameProps, 'passage' | 'slot' | 'onClose'> & {
    kind: 'flight' | 'jump';
    /** The recording as it can play along now. */
    recording: Song;
    /** The game is over: the player has its engine back. */
    onRelease: () => void;
  }) {
  const latest = useRef({ recording, onRelease });
  useEffect(() => {
    latest.current = { recording, onRelease };
  });
  const [band] = useState(() => createBand(() => latest.current.recording));
  useEffect(
    () => () => {
      band.dispose();
      latest.current.onRelease();
    },
    [band],
  );
  const Game = kind === 'jump' ? RockerView : EarGame;
  return <Game {...props} band={band} song={songKind(recording)} pitch={recording.semitones} />;
}

/**
 * The games over the whole window: the note lane, the guitar flight and the jump game, all with the
 * same passage of the song, which is that of the practice view.
 */
export function GamesView({
  kind,
  onKind,
  passages,
  current,
  looping,
  following,
  duration,
  onPick,
  lane,
  songFor,
  onRelease,
  onClose,
  ...game
}: Shared & {
  kind: GameKind;
  onKind: (kind: GameKind) => void;
  passages: GamePassage[];
  /** The one set in the practice view. */
  current: GamePassage | null;
  looping: boolean;
  /** The band master controls the playback: the passage is then chosen for the game alone. */
  following: boolean;
  /** Of the recording. */
  duration: number;
  /** Sets the passage in the practice view too; null is the whole song. */
  onPick: (passage: GamePassage | null) => void;
  /** The note lane, showing this track (null: the own one); Escape closes it. */
  lane: (track: number | null, onClose: () => void) => ReactNode;
  songFor: (track: number) => Song;
  onRelease: () => void;
  onClose: () => void;
}) {
  const [own, setOwn] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const inLane = kind === 'lane';
  const usable = (item: GamePassage) => !item.unsynced;
  const kept = following ? passages.find((item) => item.id === own) : current;
  const played =
    (kept && usable(kept) ? kept : null) ??
    passages.find((item) => usable(item) && item.kind === 'solo') ??
    passages.find(usable) ??
    null;
  const shown = inLane ? (following || !looping ? null : current) : played;

  const pick = (item: GamePassage | null) => {
    setOpen(false);
    if (following) setOwn(item?.id ?? null);
    else onPick(item);
  };
  const play = (next: GameKind) => {
    setOpen(false);
    if (next === kind) return;
    // What is played now is what one practises afterwards.
    if (next !== 'lane' && !following && played && (played !== current || !looping)) onPick(played);
    onKind(next);
  };

  // Escape closes the list first; the games and the lane see the key before this view does.
  const close = () => (open ? setOpen(false) : onClose());
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  // The space bar belongs to the games, not to the button that was clicked last.
  useEffect(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, []);
  const [steadyClose] = useState(() => () => latest.current());

  const solos = passages.filter((item) => item.kind === 'solo' || item.kind === 'part');
  const loops = passages.filter((item) => !solos.includes(item));
  const rows = [...stripRows(loops, 2), ...stripRows(solos, 1)];
  const time = (item: GamePassage) => `${formatTime(item.start)} – ${formatTime(item.end)}`;
  const blocked = (item: GamePassage) => (inLane ? following : !usable(item));
  const line = (item: GamePassage) => (
    <button
      key={item.id}
      type="button"
      className="games-line"
      aria-pressed={shown?.id === item.id}
      disabled={blocked(item)}
      onClick={() => pick(item)}
    >
      <i className={item.color === SOLO_COLOR && solos.includes(item) ? 'solo' : ''} style={dot(item)} />
      <strong>{item.name}</strong>
      <small>{time(item)}</small>
    </button>
  );
  return (
    <div className="games" style={{ '--games-rows': rows.length } as CSSProperties}>
      <header className="games-head" onMouseDown={(event) => event.preventDefault()}>
        <div className="games-bar">
          <button type="button" className="games-back" aria-label={t('Back to practice')} onClick={onClose}>
            <ChevronLeft size={22} aria-hidden="true" />
            <span>{t('Practice')}</span>
          </button>
          <button
            type="button"
            className="games-passage"
            aria-expanded={open}
            aria-label={t('What to play: {name}', { name: shown?.name ?? t('Whole song') })}
            onClick={() => setOpen(!open)}
          >
            <i style={shown ? dot(shown) : undefined} />
            <strong>{shown?.name ?? (inLane ? t('Whole song') : t('No loop'))}</strong>
            <small>{shown && time(shown)}</small>
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          <div className="games-kinds" role="group" aria-label={t('Game')}>
            {(
              [
                ['lane', t('Note lane')],
                ['flight', t('Guitar flight')],
                ['jump', t('Jump game')],
              ] as const
            ).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => play(id)}>
                {label}
              </button>
            ))}
          </div>
          <div className="games-slot" ref={setSlot} />
        </div>
        {rows.length > 0 && duration > 0 && (
          <div className="games-strip" role="group" aria-label={t('Loops and solos in the song')}>
            {rows.map((row, i) => (
              <div key={i}>
                {row.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    title={`${item.name} · ${time(item)}`}
                    aria-pressed={shown?.id === item.id}
                    disabled={blocked(item)}
                    style={
                      {
                        '--passage': item.color,
                        left: `${(item.start / duration) * 100}%`,
                        width: `${((item.end - item.start) / duration) * 100}%`,
                      } as CSSProperties
                    }
                    onClick={() => pick(item)}
                  >
                    {item.name}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
      </header>
      {open && (
        <div
          className="games-shade"
          onClick={(event) => event.target === event.currentTarget && setOpen(false)}
        >
          <section className="games-list" aria-label={t('What do you want to play?')}>
            <h3>{t('What do you want to play?')}</h3>
            {loops.length > 0 && <h4>{t('Your loops')}</h4>}
            {loops.map(line)}
            {!inLane && loops.some((item) => item.unsynced) && (
              <p>{t('Loops can be played here once the notes are synced with the recording.')}</p>
            )}
            {solos.length > 0 && <h4>{solos[0].kind === 'solo' ? t('Solos') : t('Your track')}</h4>}
            {solos.map(line)}
            <hr />
            <button
              type="button"
              className="games-line"
              aria-pressed={inLane && !shown}
              disabled={!inLane}
              onClick={() => pick(null)}
            >
              <i />
              <strong>{t('Whole song')}</strong>
              <small>{!inLane && t('only in the note lane for now')}</small>
            </button>
            {inLane && following && <p>{t('In the band session the master controls playback.')}</p>}
          </section>
        </div>
      )}
      {inLane ? (
        lane(shown && solos.includes(shown) ? shown.track : null, steadyClose)
      ) : (
        <Listening
          key="listening"
          {...game}
          kind={kind}
          passage={played}
          slot={slot}
          recording={songFor(played?.track ?? -1)}
          onRelease={onRelease}
          onClose={steadyClose}
        />
      )}
    </div>
  );
}

const dot = (item: GamePassage): CSSProperties => ({ borderColor: item.color, background: item.color });
