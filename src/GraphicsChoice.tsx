import { X } from 'lucide-react';
import { useState } from 'react';
import { Choice } from './EarGame';
import { t } from './i18n';
import { graphicsCard, highPossible, type Failure, type HighGraphics } from './rockerGraphics';

const reason = ({ pictures }: Failure) =>
  pictures === null
    ? t('The high graphics did not start.')
    : t('The high graphics were too slow: {n} pictures a second.', { n: pictures });

/** The setting of both games by ear for how much the graphics card gets to do. */
export function GraphicsChoice({ high, failure, choose }: HighGraphics) {
  if (!highPossible) return null;
  const card = graphicsCard();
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
        {failure ? reason(failure) : t('High is made for computers with a graphics card.')}
        {card && <> {t('In use: {card}', { card })}</>}
      </p>
    </>
  );
}

/** Says that the picture has changed by itself, and why. */
export function GraphicsNote({ failure, choose }: HighGraphics) {
  const [read, setRead] = useState<Failure | undefined>(failure);
  if (!failure || read === failure) return null;
  return (
    <div className="graphics-note" role="status">
      <span>
        {reason(failure)} {t('Now it is the simple ones.')}
      </span>
      <button type="button" onClick={() => choose('high')}>
        {t('Try again')}
      </button>
      <button type="button" className="ear-icon" aria-label={t('Close')} onClick={() => setRead(failure)}>
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}
