import { Choice } from './EarGame';
import { t } from './i18n';
import { highPossible, type HighGraphics } from './rockerGraphics';

/** The setting of both games by ear for how much the graphics card gets to do. */
export function GraphicsChoice({ high, failed, choose }: HighGraphics) {
  if (!highPossible) return null;
  return (
    <>
      <div className="ear-row">
        <span>{t('Graphics')}</span>
        <Choice
          label={t('Graphics')}
          value={high ? 'high' : 'simple'}
          options={[
            ['high', t('High')],
            ['simple', t('Simple')],
          ]}
          onChange={choose}
        />
      </div>
      <p className="ear-note-line">
        {failed
          ? t('The high graphics were too slow for this computer or did not start.')
          : t('High is made for computers with a graphics card.')}
      </p>
    </>
  );
}
