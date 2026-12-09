import { useEffect, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { t } from './i18n';

type Status = {
  sampleRate: number;
  frames: number;
  loadMean: number;
  loadPeak: number;
  duplex: boolean;
  /** iPhone only: callbacks that played without their input. */
  dropouts: number | null;
  /** iPhone only: whether NAM runs on Apple's Accelerate. */
  accelerate: boolean | null;
};

/**
 * What the open native engine really runs at: the buffer (also when the driver chose it), the
 * load of the effects and the player, and on the iPhone dropouts and the NAM switch. Read once
 * a second while shown; nothing without an open engine.
 */
export function EngineStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const [startDropouts, setStartDropouts] = useState<number | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    const read = () =>
      void invoke<Status | null>('native_engine_status')
        .then((next) => alive && setStatus(next))
        .catch(() => {});
    read();
    const timer = setInterval(read, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  // Dropouts count from the moment the panel was opened.
  if (status?.dropouts != null && startDropouts === null) setStartDropouts(status.dropouts);
  if (!status || !status.frames) return null;
  const ms = ((status.frames / status.sampleRate) * 1000).toLocaleString(undefined, {
    maximumFractionDigits: 1,
  });
  const parts = [
    t('{frames} samples ({ms} ms)', { frames: status.frames, ms }),
    t('load {mean} % (peak {peak} %)', {
      mean: Math.round(status.loadMean),
      peak: Math.round(status.loadPeak),
    }),
  ];
  if (status.dropouts != null)
    parts.push(t('dropouts {count}', { count: status.dropouts - (startDropouts ?? status.dropouts) }));
  if (status.duplex) parts.push(t('input and output in one callback'));
  return (
    <div className="engine-status">
      <p className="analysis-hint" role="status">
        {t('Running now:')} {parts.join(' · ')}
      </p>
      {status.accelerate !== null && (
        <label className="check">
          <input
            type="checkbox"
            checked={status.accelerate}
            onChange={(event) => {
              const on = event.target.checked;
              setStatus({ ...status, accelerate: on });
              void invoke('native_nam_accelerate', { on }).catch(() => {});
            }}
          />
          {t('NAM through Apple Accelerate (matrix unit)')}
        </label>
      )}
    </div>
  );
}
