import { useEffect, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { androidPreview } from './platform';
import { Drum, Gauge, Hand, X } from 'lucide-react';
import type { Loop, LoopRhythm } from './music';
import {
  MAX_BPM,
  MIN_BPM,
  barSeconds,
  exactBars,
  validBpm,
  type EffectiveRhythm,
  type SongTempo,
} from './tempo';
import { t } from './i18n';

const METERS = [2, 3, 4, 5, 6, 7, 8, 9, 12];
const UNITS = [2, 4, 8, 16];
const roundBpm = (bpm: number) => Math.round(bpm * 10) / 10;

/** Large tempo display for the header: original BPM, meter and the tempo at the current speed. */
export function TempoBadge({
  rhythm,
  speed,
  loopName,
  open,
  onToggle,
}: {
  rhythm: EffectiveRhythm;
  speed: number;
  loopName?: string;
  open: boolean;
  onToggle: () => void;
}) {
  const bpm = validBpm(rhythm.bpm) ? rhythm.bpm : null;
  return (
    <button
      className={`tempo-badge ${bpm ? '' : 'unset'}`}
      aria-expanded={open}
      title={t('Set the tempo (BPM at original speed) and the time signature')}
      onClick={onToggle}
    >
      <span className="tempo-value">
        {bpm ? (
          <>
            <strong>{roundBpm(bpm)}</strong> BPM
          </>
        ) : (
          <strong>{t('Set BPM')}</strong>
        )}
      </span>
      <span className="tempo-detail">
        <span>
          {rhythm.beatsPerBar}/{rhythm.beatUnit}
          {rhythm.own && loopName ? ` · ${t('Loop')} „${loopName}“` : ` · ${t('Song')}`}
        </span>
        {bpm && Math.abs(speed - 1) > 0.001 && (
          <span>
            {t('at {percent} %: {bpm} BPM', { percent: Math.round(speed * 100), bpm: roundBpm(bpm * speed) })}
          </span>
        )}
      </span>
    </button>
  );
}

type Proposal = { bpm: number; firstBeat: number; confidence: number };

type Props = {
  song: SongTempo;
  onSong: (tempo: SongTempo) => void;
  /** The saved loop in use, if any; it may have its own tempo. */
  loop: Loop | null;
  onLoopRhythm: (rhythm: LoopRhythm | null) => void;
  rhythm: EffectiveRhythm;
  a: number | null;
  b: number | null;
  valid: boolean;
  source?: string;
  blob?: Blob;
  onFitBars: () => void;
  onMove: (delta: number) => void;
  onClose: () => void;
};

/** Edits the song tempo (or a loop's own tempo): typed, tapped or estimated from A–B. */
export function TempoPanel(props: Props) {
  const { song, loop, rhythm } = props;
  const own = rhythm.own && !!loop;
  const [draft, setDraft] = useState(rhythm.bpm ? String(roundBpm(rhythm.bpm)) : '');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [clicking, setClicking] = useState(false);
  const taps = useRef<number[]>([]);
  const audio = useRef<AudioContext | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef(0);

  useEffect(() => setDraft(rhythm.bpm ? String(roundBpm(rhythm.bpm)) : ''), [rhythm.bpm]);
  useEffect(
    () => () => {
      request.current++;
      if (timer.current) clearTimeout(timer.current);
      void audio.current?.close();
    },
    [],
  );

  /** Applies a change to the song tempo or, with its own tempo, to the loop. */
  function apply(change: { bpm?: number | null; beatsPerBar?: number; beatUnit?: number }) {
    if (own && loop) {
      const base = loop.rhythm ?? { bpm: null, beatsPerBar: 4, beatUnit: 4, bars: null };
      props.onLoopRhythm({ ...base, ...change, bars: null, firstBeat: 0 });
    } else props.onSong({ ...song, ...change });
  }
  function commitDraft(value = draft) {
    const bpm = Number(value.replace(',', '.'));
    if (!value.trim()) apply({ bpm: null });
    else if (validBpm(bpm)) apply({ bpm: roundBpm(bpm) });
    else setDraft(rhythm.bpm ? String(roundBpm(rhythm.bpm)) : '');
  }
  function tap() {
    const now = performance.now();
    const recent = [...taps.current.filter((time) => now - time < 2500), now].slice(-8);
    taps.current = recent;
    if (recent.length < 3) return;
    const average = (recent[recent.length - 1] - recent[0]) / (recent.length - 1);
    const bpm = roundBpm(60000 / average);
    if (validBpm(bpm)) {
      setDraft(String(bpm));
      apply({ bpm });
    }
  }
  /** Android has no ffmpeg: decode the loop in the WebView as mono 22050 Hz samples for the same estimate. */
  async function loopSamples(start: number, end: number) {
    const data = props.blob
      ? await props.blob.arrayBuffer()
      : props.source
        ? await (await fetch(convertFileSrc(props.source))).arrayBuffer()
        : null;
    if (!data) throw new Error(t('The local recording is missing.'));
    const rate = 22050;
    const decoded = await new OfflineAudioContext(1, 1, rate).decodeAudioData(data);
    const from = Math.max(0, Math.floor(start * rate)),
      to = Math.min(decoded.length, Math.ceil(end * rate));
    const mono = new Float32Array(Math.max(0, to - from));
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const channel = decoded.getChannelData(c);
      for (let i = 0; i < mono.length; i++) mono[i] += channel[from + i] / decoded.numberOfChannels;
    }
    return mono.buffer;
  }
  async function estimate() {
    if (!props.valid || props.a === null || props.b === null) return;
    const token = ++request.current;
    setBusy(true);
    setError('');
    setProposal(null);
    try {
      let result: Proposal;
      if (androidPreview) {
        result = await invoke<Proposal>('estimate_rhythm_samples', await loopSamples(props.a, props.b));
      } else {
        const path =
          props.source ??
          (props.blob ? await invoke<string>('stage_media', await props.blob.arrayBuffer()) : null);
        if (!path) throw new Error(t('The local recording is missing.'));
        result = await invoke<Proposal>('analyze_loop_rhythm', {
          source: path,
          start: props.a,
          end: props.b,
        });
      }
      if (token === request.current) setProposal(result);
    } catch (e) {
      if (token === request.current) setError(String(e));
    } finally {
      if (token === request.current) setBusy(false);
    }
  }
  function stopClick() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    void audio.current?.close();
    audio.current = null;
    setClicking(false);
  }
  async function metronome() {
    if (clicking) return stopClick();
    const bpm = proposal?.bpm ?? rhythm.bpm;
    if (!validBpm(bpm)) return;
    try {
      const ctx = new AudioContext();
      audio.current = ctx;
      await ctx.resume();
      const beat = 240 / (bpm * rhythm.beatUnit);
      const seconds = Math.min(20, props.valid ? props.b! - props.a! : 8);
      for (let i = 0, time = 0; time < seconds; i++, time = i * beat) {
        const osc = ctx.createOscillator(),
          gain = ctx.createGain();
        osc.frequency.value = i % rhythm.beatsPerBar === 0 ? 1500 : 1000;
        gain.gain.setValueAtTime(0.14, ctx.currentTime + time);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + time + 0.04);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + time);
        osc.stop(ctx.currentTime + time + 0.05);
      }
      setClicking(true);
      timer.current = setTimeout(stopClick, seconds * 1000 + 100);
    } catch {
      setError(t('The metronome could not be started.'));
      stopClick();
    }
  }

  const length = props.valid ? props.b! - props.a! : null;
  const bars = length !== null ? exactBars(length, rhythm) : null;
  const onGrid = bars !== null && Math.abs(bars - Math.round(bars)) < 0.02;
  return (
    <section className="tempo-panel" aria-label={t('Tempo and time signature')}>
      <div className="tempo-panel-head">
        <strong>{t('Tempo and time signature')}</strong>
        <span className="muted">{t('BPM always refer to the original speed (100 %).')}</span>
        <button className="icon-button" title={t('Close')} onClick={props.onClose}>
          <X size={16} />
        </button>
      </div>
      {loop && (
        <div className="tempo-scope" role="radiogroup" aria-label={t('Applies to')}>
          <button
            role="radio"
            aria-checked={!own}
            className="practice-chip"
            onClick={() => own && props.onLoopRhythm(null)}
          >
            {t('Whole song')}
          </button>
          <button
            role="radio"
            aria-checked={own}
            className="practice-chip"
            title={t('For tempo changes: this loop gets its own BPM and time signature.')}
            onClick={() =>
              !own &&
              props.onLoopRhythm({
                bpm: song.bpm,
                beatsPerBar: song.beatsPerBar,
                beatUnit: song.beatUnit,
                bars: null,
                firstBeat: 0,
              })
            }
          >
            {t('Only loop „{name}“', { name: loop.name })}
          </button>
        </div>
      )}
      <div className="practice-row tempo-row">
        <label className="tempo-input">
          <span>BPM</span>
          <input
            inputMode="decimal"
            aria-label={t('Tempo in BPM at original speed')}
            placeholder="—"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => commitDraft()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitDraft();
            }}
          />
        </label>
        <button
          className="button subtle"
          disabled={!rhythm.bpm || rhythm.bpm / 2 < MIN_BPM}
          onClick={() => apply({ bpm: roundBpm(rhythm.bpm! / 2) })}
        >
          ½
        </button>
        <button
          className="button subtle"
          disabled={!rhythm.bpm || rhythm.bpm * 2 > MAX_BPM}
          onClick={() => apply({ bpm: roundBpm(rhythm.bpm! * 2) })}
        >
          ×2
        </button>
        <button className="button subtle" title={t('Tap along at least three times')} onClick={tap}>
          <Hand size={15} /> {t('Tap')}
        </button>
        <label className="tempo-meter">
          <span>{t('Time signature')}</span>
          <select value={rhythm.beatsPerBar} onChange={(e) => apply({ beatsPerBar: +e.target.value })}>
            {METERS.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
          /
          <select value={rhythm.beatUnit} onChange={(e) => apply({ beatUnit: +e.target.value })}>
            {UNITS.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </label>
        <button
          className="button subtle"
          disabled={busy || !props.valid || (length ?? 0) < 4 || (length ?? 0) > 180}
          title={
            props.valid && (length ?? 0) >= 4
              ? t('Estimates the pulse in A–B from the attacks. Check the result by listening.')
              : t('Set A and B at least four seconds apart.')
          }
          onClick={() => void estimate()}
        >
          <Gauge size={15} /> {busy ? t('Estimating rhythm …') : t('Estimate from A–B')}
        </button>
        <button
          className="button subtle"
          disabled={!validBpm(proposal?.bpm ?? rhythm.bpm)}
          onClick={() => void metronome()}
        >
          <Drum size={15} /> {clicking ? t('Stop metronome') : t('Metronome')}
        </button>
      </div>
      {proposal && (
        <div className="practice-detail">
          <span>
            {t('Suggestion: {bpm} BPM', { bpm: proposal.bpm.toFixed(1) })} ·{' '}
            {proposal.confidence > 0.45 ? t('steady pulse') : t('uncertain, please check')}
          </span>
          <button
            className="button subtle small"
            disabled={proposal.bpm / 2 < MIN_BPM}
            onClick={() => setProposal({ ...proposal, bpm: proposal.bpm / 2 })}
          >
            ½
          </button>
          <button
            className="button subtle small"
            disabled={proposal.bpm * 2 > MAX_BPM}
            onClick={() => setProposal({ ...proposal, bpm: proposal.bpm * 2 })}
          >
            ×2
          </button>
          <button
            className="button light small"
            onClick={() => {
              apply({ bpm: roundBpm(proposal.bpm) });
              setProposal(null);
            }}
          >
            {t('Apply')}
          </button>
          {proposal.firstBeat > 0.02 && (
            <button
              className="button subtle small"
              title={t('Moves the whole loop so that A lies on the first detected beat.')}
              onClick={() => {
                props.onMove(proposal.firstBeat);
                setProposal({ ...proposal, firstBeat: 0 });
              }}
            >
              {t('Move A onto the first beat (+{seconds} s)', { seconds: proposal.firstBeat.toFixed(2) })}
            </button>
          )}
        </div>
      )}
      <div className="practice-row tempo-row">
        <label className="tempo-snap">
          <input
            type="checkbox"
            checked={song.snap}
            onChange={(e) => props.onSong({ ...song, snap: e.target.checked })}
          />
          {t('Snap the loop length to whole bars')}
        </label>
        {length !== null && bars !== null && (
          <span className={onGrid ? 'muted' : 'tempo-off-grid'}>
            {t('A–B: {seconds} s = {bars} bars', { seconds: length.toFixed(2), bars })}
          </span>
        )}
        {length !== null && bars !== null && !onGrid && (
          <button className="button subtle small" onClick={props.onFitBars}>
            {t('Fit to {bars} whole bars', { bars: Math.max(1, Math.round(bars)) })}
          </button>
        )}
        {barSeconds(rhythm) !== null && (
          <span className="muted">
            {t('1 bar = {seconds} s', { seconds: barSeconds(rhythm)!.toFixed(2) })}
          </span>
        )}
      </div>
      <p className="analysis-hint">
        {t(
          'A counts as the first beat of a bar. Move the whole loop until A sits on the "one"; the bar lines on the waveform help. With live recordings the tempo can drift, so turn snapping off for long loops if needed.',
        )}
      </p>
      {error && (
        <p className="analysis-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
