/** Settings both solo games share: what plays along, and hearing one's own guitar. */
import { Choice } from './EarGame';
import type { SongKind } from './earBand';
import type { EarPrefs } from './earPrefs';
import { t } from './i18n';

type Props = { prefs: EarPrefs; change: (part: Partial<EarPrefs>) => void };

export function HearMyself({ prefs, change }: Props) {
  return (
    <>
      <div className="ear-row">
        <span>{t('Hear my guitar')}</span>
        <Choice
          label={t('Hear my guitar')}
          value={prefs.monitor ? 'on' : 'off'}
          options={[
            ['on', t('With effects')],
            ['off', t('Off')],
          ]}
          onChange={(value) => change({ monitor: value === 'on' })}
        />
      </div>
      <p>
        {t(
          'With the effect chain set for this loop or song. Switch it off if you already hear yourself through the interface or an amp, or if you play into a microphone without headphones.',
        )}
      </p>
    </>
  );
}

export function Accompaniment({ prefs, song, change }: Props & { song: SongKind }) {
  return (
    <>
      <div className="ear-row">
        <span>{t('Plays along in time')}</span>
        <Choice
          label={t('Plays along in time')}
          value={prefs.backing}
          options={[
            ['song', t('Recording')],
            ['clicks', t('Clicks only')],
            ['chords', t('Chords')],
          ]}
          onChange={(backing) => change({ backing })}
        />
      </div>
      {prefs.backing === 'song' && (
        <p>
          {song === 'apart'
            ? t(
                'The recording plays at the game’s tempo, with its guitar very quiet. Its pitch is the one you set for practising.',
              )
            : song === 'mixed'
              ? t(
                  'The recording plays at the game’s tempo. Separate its tracks in the preparation, and its guitar becomes very quiet. Its pitch is the one you set for practising.',
                )
              : t('Only clicks for now: this needs a recording that is matched with the score.')}
        </p>
      )}
    </>
  );
}

/** Why the guitar cannot be heard, and how to open the audio engine again. */
export type EngineProblem = { text: string; reason?: string; restart?: () => void };
export function NoEngine({ problem }: { problem: EngineProblem | null }) {
  if (!problem?.restart) return null;
  return (
    <div className="ear-error">
      {problem.reason && <p>{problem.reason}</p>}
      <button type="button" className="ear-restart" onClick={problem.restart}>
        {t('Start the audio engine again')}
      </button>
    </div>
  );
}
