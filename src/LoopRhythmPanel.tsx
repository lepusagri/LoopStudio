import { Fold } from './Fold';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { Loop, LoopRhythm } from './music';
import type { ScoreDocument } from './ScoreStudio';
import { t } from './i18n';
type Proposal = { bpm: number; firstBeat: number; confidence: number; beats: number[] };
export function LoopRhythmPanel({
  loop,
  source,
  blob,
  document: doc,
  onChange,
}: {
  loop: Loop;
  source?: string;
  blob?: Blob;
  document: ScoreDocument | null;
  onChange: (rhythm: LoopRhythm) => void;
}) {
  const rhythm = loop.rhythm ?? { bpm: null, beatsPerBar: 4, beatUnit: 4, bars: null };
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [proposal, setProposal] = useState<Proposal | null>(null),
    [preview, setPreview] = useState(false);
  const revision = useRef(0),
    audio = useRef<AudioContext | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const duration = loop.end - loop.start;
  function stop() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    void audio.current?.close();
    audio.current = null;
    setPreview(false);
  }
  useEffect(
    () => () => {
      revision.current++;
      if (timer.current) clearTimeout(timer.current);
      void audio.current?.close();
    },
    [],
  );
  function change(values: Partial<LoopRhythm>) {
    stop();
    onChange({ ...rhythm, ...values });
  }
  async function analyze() {
    const token = ++revision.current;
    setBusy(true);
    setError('');
    stop();
    try {
      const path = source ?? (blob ? await invoke<string>('stage_media', await blob.arrayBuffer()) : null);
      if (!path) throw new Error(t('The local recording is missing.'));
      const result = await invoke<Proposal>('analyze_loop_rhythm', {
        source: path,
        start: loop.start,
        end: loop.end,
      });
      if (token === revision.current) setProposal(result);
    } catch (e) {
      if (token === revision.current) setError(String(e));
    } finally {
      if (token === revision.current) setBusy(false);
    }
  }
  async function clickTrack() {
    if (preview) {
      stop();
      return;
    }
    const bpm = proposal?.bpm ?? rhythm.bpm;
    if (!bpm) return;
    try {
      const ctx = new AudioContext();
      audio.current = ctx;
      await ctx.resume();
      const first = proposal?.firstBeat ?? rhythm.firstBeat ?? 0;
      const interval = 60 / bpm;
      for (let t = first; t < Math.min(duration, 20); t += interval) {
        const osc = ctx.createOscillator(),
          gain = ctx.createGain();
        osc.frequency.value = 1000;
        gain.gain.setValueAtTime(0.12, ctx.currentTime + t);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.04);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + t);
        osc.stop(ctx.currentTime + t + 0.05);
      }
      setPreview(true);
      timer.current = setTimeout(stop, Math.min(duration, 20) * 1000 + 100);
    } catch {
      setError(t('The metronome could not be started.'));
      stop();
    }
  }
  const count = rhythm.bpm ? (duration * rhythm.bpm * rhythm.beatUnit) / (240 * rhythm.beatsPerBar) : null;
  const expected =
    rhythm.bpm && rhythm.bars
      ? (((rhythm.bars * rhythm.beatsPerBar * 4) / rhythm.beatUnit) * 60) / rhythm.bpm
      : null;
  return (
    <Fold
      id="rhythm"
      defaultOpen={false}
      className="instrument-card"
      title={t('Loop rhythm')}
      meta={`${loop.name} · ${rhythm.bpm ? `${Math.round(rhythm.bpm)} BPM · ` : ''}${rhythm.beatsPerBar}/${rhythm.beatUnit} · ${duration.toFixed(2)} s`}
    >
      <div className="instrument-toolbar">
        <button
          className="button subtle"
          disabled={busy || duration < 4 || duration > 180}
          onClick={() => void analyze()}
        >
          {busy ? t('Estimating rhythm …') : t('Estimate rhythm')}
        </button>
      </div>
      <div className="score-controls">
        <label>
          BPM{' '}
          <input
            aria-label="Loop BPM"
            type="number"
            min="20"
            max="400"
            step=".1"
            value={rhythm.bpm ?? ''}
            onChange={(e) => {
              const n = +e.target.value;
              if (!e.target.value || (n >= 20 && n <= 400)) change({ bpm: e.target.value ? n : null });
            }}
          />
        </label>
        <label>
          {t('Time signature')}{' '}
          <select value={rhythm.beatsPerBar} onChange={(e) => change({ beatsPerBar: +e.target.value })}>
            {[2, 3, 4, 5, 6, 7, 8, 9, 12].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>{' '}
          /{' '}
          <select value={rhythm.beatUnit} onChange={(e) => change({ beatUnit: +e.target.value })}>
            {[2, 4, 8, 16].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <label>
          {t('Bars')}{' '}
          <input
            aria-label={t('Bars in the loop')}
            type="number"
            min="1"
            max="512"
            value={rhythm.bars ?? ''}
            onChange={(e) => {
              const n = +e.target.value;
              if (!e.target.value || (Number.isInteger(n) && n >= 1 && n <= 512))
                change({ bars: e.target.value ? n : null });
            }}
          />
        </label>
        <label>
          {t('First downbeat after A')}{' '}
          <input
            type="number"
            min="0"
            max={duration}
            step=".01"
            value={rhythm.firstBeat ?? 0}
            onChange={(e) => {
              const n = +e.target.value;
              if (n >= 0 && n < duration) change({ firstBeat: n });
            }}
          />{' '}
          s
        </label>
      </div>
      {proposal && (
        <div className="score-controls">
          <span>
            {t('Suggestion: {bpm} BPM', { bpm: proposal.bpm.toFixed(1) })} ·{' '}
            {proposal.confidence > 0.45 ? t('steady pulse') : t('uncertain, please check')}
          </span>
          <button
            className="button subtle"
            disabled={proposal.bpm < 40}
            onClick={() => setProposal({ ...proposal, bpm: proposal.bpm / 2 })}
          >
            {t('½ tempo')}
          </button>
          <button
            className="button subtle"
            disabled={proposal.bpm > 200}
            onClick={() => setProposal({ ...proposal, bpm: proposal.bpm * 2 })}
          >
            {t('Double tempo')}
          </button>
          <button
            className="button light"
            onClick={() => {
              change({
                bpm: Math.round(proposal.bpm * 10) / 10,
                firstBeat: proposal.firstBeat,
                confidence: proposal.confidence,
              });
              setProposal(null);
            }}
          >
            {t('Apply tempo and start')}
          </button>
        </div>
      )}
      {(proposal || rhythm.bpm) && (
        <div className="score-controls">
          <button className="button subtle" onClick={() => void clickTrack()}>
            {preview ? t('Stop metronome') : t('Check with metronome (max. 20 s)')}
          </button>
          <span>
            {count !== null
              ? t('The loop lasts about {bars} bars at a constant tempo.', { bars: count.toFixed(2) })
              : ''}
          </span>
          {count !== null &&
            Math.round(count) >= 1 &&
            Math.round(count) <= 512 &&
            Math.abs(count - Math.round(count)) < 0.15 && (
              <button className="button subtle" onClick={() => change({ bars: Math.round(count) })}>
                {t('Use {bars} whole bars', { bars: Math.round(count) })}
              </button>
            )}
        </div>
      )}
      {expected !== null && Math.abs(expected - duration) > 0.15 && (
        <p className="analysis-hint score-description">
          {t('Bar length and loop duration differ by {seconds} s. Check the downbeat, pickup and A/B.', {
            seconds: (expected - duration).toFixed(2),
          })}
        </p>
      )}
      {doc && (
        <p className="analysis-hint score-description">
          {t('Score: {bpm} BPM · {seconds} s.', {
            bpm: doc.bpm.toFixed(1),
            seconds: doc.duration.toFixed(2),
          })}{' '}
          {Math.abs(doc.duration - duration) > 0.15
            ? t('The duration differs from the loop; check the alignment in the score player.')
            : t('The duration matches the loop.')}
        </p>
      )}
      <p className="analysis-hint score-description">
        {t(
          'Local rhythm estimate. Check the time signature and first downbeat by listening; half or double tempo may also fit.',
        )}
      </p>
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
    </Fold>
  );
}
