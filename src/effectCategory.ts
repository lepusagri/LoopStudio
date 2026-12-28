import { t } from './i18n';

/** Category of a built-in effect: its label in the signal path and the colour of its stripe. */
export function category(kind: string): { label: string; color: string } {
  switch (kind) {
    case 'gate':
    case 'compressor':
      return { label: t('Dynamics'), color: '#8c96a6' };
    case 'nam':
      return { label: t('Amp'), color: '#f5a524' };
    case 'cabinet':
      return { label: t('Cabinet'), color: '#c9a46b' };
    case 'wah':
      return { label: t('Filter'), color: '#fb7185' };
    case 'eq':
      return { label: t('EQ'), color: '#2dd4bf' };
    case 'chorus':
      return { label: t('Modulation'), color: '#60a5fa' };
    case 'delay':
      return { label: t('Delay'), color: '#34d399' };
    case 'reverb':
      return { label: t('Reverb'), color: '#a78bfa' };
    case 'pitch':
      return { label: t('Pitch'), color: '#f472b6' };
    case 'vst3':
      return { label: t('Plugin · VST3'), color: '#4cc9f0' };
    case 'au':
      return { label: t('Plugin · AU'), color: '#4cc9f0' };
    default:
      return { label: t('Effect'), color: '#8c96a6' };
  }
}
