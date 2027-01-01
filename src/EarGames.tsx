import { useState, type ReactNode } from 'react';
import { Choice, EarGame, type EarGameProps } from './EarGame';
import { loadEarGameKind, saveEarGameKind, type EarGameKind } from './earPrefs';
import { t } from './i18n';
import { RockerView } from './RockerView';

/** Learning a solo by ear, as one of two games: both share the solo and how one answers. */
export function EarGames(props: Omit<EarGameProps, 'chosen' | 'onChoose' | 'games'>) {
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
  return <Game {...props} chosen={chosen} onChoose={setChosen} games={games} />;
}
