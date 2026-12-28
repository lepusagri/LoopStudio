import type { ParamInfo } from './sound';

/** `value` on the steps of `param` and within its range. */
export function knobValue(param: ParamInfo, value: number): number {
  const span = param.max - param.min;
  const step = span > 50 ? 1 : span > 5 ? 0.1 : 0.01;
  return Math.min(param.max, Math.max(param.min, Math.round(value / step) * step));
}

/** Where `value` stands in the range of `param`, 0 to 1. */
export function knobShare(param: ParamInfo, value: number): number {
  const span = param.max - param.min;
  return span > 0 ? Math.min(1, Math.max(0, (value - param.min) / span)) : 0;
}

export function formatValue(param: ParamInfo, value: number): string {
  const rounded =
    Math.abs(value) >= 10 || param.unit === '%' ? Math.round(value) : Math.round(value * 10) / 10;
  const sign = param.unit === 'dB' && rounded > 0 ? '+' : '';
  return `${sign}${String(rounded).replace('-', '−')}${param.unit ? ` ${param.unit}` : ''}`;
}
