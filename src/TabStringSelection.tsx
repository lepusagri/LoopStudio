import { t } from './i18n';
export function TabStringSelection({
  value,
  onChange,
  disabled = false,
}: {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}) {
  return (
    <label>
      {t('Tablature')}{' '}
      <select value={value} disabled={disabled} onChange={(e) => onChange(+e.target.value)}>
        <option value={6}>{t('Guitar · 6 strings')}</option>
        <option value={7}>{t('Guitar · 7 strings')}</option>
        <option value={4}>{t('Bass · 4 strings')}</option>
        <option value={5}>{t('Bass · 5 strings')}</option>
        <option value={0}>{t('Detect number of strings')}</option>
      </select>
    </label>
  );
}
