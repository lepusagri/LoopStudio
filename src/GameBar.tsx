/** The controls the guitar flight and the jump game have in common: both are played the same way. */
import { Choice } from './Choice';
import { Difficulty, NeckSwitch } from './Difficulty';
import type { EarOptions, EarSolo } from './earGameState';
import { PieceRange } from './PieceRange';
import { TEMPOS } from './rockerPrefs';
import type { Step } from './soloEar';
import { t } from './i18n';

type Set = Pick<EarOptions, 'mode' | 'tempo' | 'help'> & { neck: boolean };

export function GameBar({
  mode,
  tempo,
  help,
  neck,
  neckNeeded,
  change,
  game,
  range,
  what,
}: Set & {
  /** The neck cannot be hidden now. */
  neckNeeded: boolean;
  change: (part: Partial<Set>) => void;
  game: { pieces: number; choose: (from: number, to: number) => void } | null;
  /** The pieces being practised. */
  range: Step | undefined;
  what?: EarSolo['what'];
}) {
  return (
    <div className="rocker-bar">
      <Choice
        label={t('Way to play')}
        value={mode}
        options={[
          ['calm', t('Find')],
          ['beat', t('In time')],
        ]}
        onChange={(mode) => change({ mode })}
      />
      {mode === 'beat' && (
        <select
          className="rocker-tempo"
          aria-label={t('Tempo')}
          value={tempo}
          onChange={(event) => change({ tempo: Number(event.target.value) })}
        >
          {TEMPOS.map((tempo) => (
            <option key={tempo} value={tempo}>
              {tempo} %
            </option>
          ))}
        </select>
      )}
      <Difficulty value={help} onChange={(help) => change({ help })} />
      <NeckSwitch on={neck} needed={neckNeeded} onChange={(neck) => change({ neck })} />
      {game && range && (
        <PieceRange
          what={what}
          pieces={game.pieces}
          from={range.from}
          to={range.to}
          onChoose={(from, to) => game.choose(from, to)}
        />
      )}
    </div>
  );
}

export function GameButtons({
  calm,
  playing,
  busy,
  done,
  hinted,
  onHint,
  onListen,
  onGo,
  onPlayAlong,
}: {
  calm: boolean;
  playing: boolean;
  /** It goes on by itself in a moment. */
  busy: boolean;
  /** All was played. */
  done: boolean;
  /** There is no note to show, or it is shown already. */
  hinted: boolean;
  onHint: () => void;
  onListen: () => void;
  onGo: () => void;
  onPlayAlong: () => void;
}) {
  // The space bar plays along; it must not press the button again.
  const press = (run: () => void) => (event: { currentTarget: HTMLElement }) => {
    event.currentTarget.blur();
    run();
  };
  return (
    <div className="ear-play">
      {calm ? (
        <button type="button" disabled={hinted} onClick={onHint}>
          {t('Show note')}
        </button>
      ) : (
        <button type="button" disabled={playing || busy || done} onClick={onListen}>
          {t('Listen')}
        </button>
      )}
      <button type="button" className="ear-go" disabled={busy} onClick={press(onGo)}>
        {playing ? t('Stop') : done ? t('From the start') : calm ? t('Listen') : t('Play along')}
      </button>
      {calm && (
        <button type="button" disabled={playing || busy} title={t('In time')} onClick={press(onPlayAlong)}>
          {t('Play along')}
        </button>
      )}
    </div>
  );
}
