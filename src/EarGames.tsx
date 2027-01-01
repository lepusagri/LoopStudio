import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Choice, EarGame, type EarGameProps } from './EarGame';
import { createBand, songKind, type Song } from './earBand';
import { loadEarGameKind, saveEarGameKind, type EarGameKind } from './earPrefs';
import { t } from './i18n';
import { RockerView } from './RockerView';

/** Learning a solo by ear, as one of two games: both share the solo and how one answers. */
export function EarGames({
  recording,
  onRelease,
  ...props
}: Omit<EarGameProps, 'pitch' | 'chosen' | 'onChoose' | 'games' | 'band' | 'song'> & {
  /** The recording as it can play along now. */
  recording: Song;
  /** The games are over: the player has its engine back. */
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
  const [kind, setKind] = useState(loadEarGameKind);
  const [chosen, setChosen] = useState<string | null>(null);
  const games: ReactNode = (
    <div className="ear-games">
      <Choice<EarGameKind>
        label={t('Game')}
        value={kind}
        options={[
          ['flight', t('Guitar flight')],
          ['jump', t('Jump game')],
        ]}
        onChange={(next) => {
          saveEarGameKind(next);
          setKind(next);
        }}
      />
    </div>
  );
  const Game = kind === 'jump' ? RockerView : EarGame;
  return (
    <Game
      {...props}
      band={band}
      song={songKind(recording)}
      pitch={recording.semitones}
      chosen={chosen}
      onChoose={setChosen}
      games={games}
    />
  );
}
