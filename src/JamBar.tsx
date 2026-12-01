import { useBandSession } from './bandSession';
import { jamDisplay, useJamSession } from './jam';
import { t } from './i18n';

/** Small status pill while a jam session runs, on every page; above the band pill when both run. */
export function JamBar({ onOpen }: { onOpen: () => void }) {
  const jam = useJamSession();
  const band = useBandSession();
  const display = jamDisplay(jam);
  if (!display) return null;
  return (
    <button
      className={`band-bar jam-bar ${display.tone}${band.role !== 'off' ? ' stacked' : ''}`}
      onClick={onOpen}
      title={t('Jam session')}
    >
      <span className="jam-dot" aria-hidden="true" />
      {display.text}
    </button>
  );
}
