import { useEffect, useRef, useState } from 'react';
import type { NoteTrack } from './music';
import { channelForIndex, defaultSound, ScoreSynth, SOUNDS, type SoundId } from './scoreSynth';
import { installFullSoundBank, loadSoundBank } from './soundBank';
import { t } from './i18n';

export type SynthStatus = 'idle' | 'loading' | 'ready' | 'error';
const PREFIX = 'loopstudio.sound.';

function storedSound(trackName: string): SoundId | null {
  try {
    const value = localStorage.getItem(PREFIX + trackName);
    return SOUNDS.some((s) => s.id === value) ? (value as SoundId) : null;
  } catch {
    return null;
  }
}
function storeSound(trackName: string, sound: SoundId) {
  try {
    localStorage.setItem(PREFIX + trackName, sound);
  } catch {
    // Remembering the sound is a convenience only.
  }
}

/** Sampler state for the score player: sound bank, per-track sounds and MIDI channels. */
export function useScoreSynth(tracks: NoteTrack[]) {
  const synth = useRef<ScoreSynth | null>(null);
  const [status, setStatus] = useState<SynthStatus>('idle');
  const [fullBank, setFullBank] = useState<boolean | null>(null);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState('');
  const [overrides, setOverrides] = useState<Record<string, SoundId>>({});
  const soundFor = (track: NoteTrack): SoundId =>
    overrides[track.name] ?? storedSound(track.name) ?? defaultSound(track.name);
  const channels = new Map(tracks.map((t, index) => [t.id, channelForIndex(index)]));
  const assignment = tracks.map((t) => `${channels.get(t.id)}:${soundFor(t)}`).join(',');

  useEffect(() => {
    tracks.forEach((t) => synth.current?.setSound(channels.get(t.id)!, soundFor(t)));
    // `assignment` captures every change of tracks, channels and sounds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignment, status]);

  /** Creates the sampler on first playback (needs a running AudioContext). */
  async function ensure(ctx: AudioContext) {
    if (synth.current || status === 'loading') return;
    setStatus('loading');
    setError('');
    try {
      const bank = await loadSoundBank();
      const created = await ScoreSynth.create(ctx, bank.bytes);
      if (ctx.state === 'closed') return created.dispose();
      synth.current = created;
      setFullBank(bank.full);
      setStatus('ready');
    } catch (e) {
      setStatus('error');
      setError(
        t('Score sound not available: {reason}', { reason: e instanceof Error ? e.message : String(e) }),
      );
    }
  }
  /** Forget the sampler (its AudioContext was closed or the bank changed). */
  function release() {
    synth.current?.dispose();
    synth.current = null;
    setStatus('idle');
  }
  function setSound(track: NoteTrack, sound: SoundId) {
    storeSound(track.name, sound);
    setOverrides((old) => ({ ...old, [track.name]: sound }));
  }
  async function installFull() {
    setInstalling(true);
    setError('');
    try {
      await installFullSoundBank();
      release();
      setFullBank(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setInstalling(false);
    }
  }
  return {
    synth,
    channels,
    status,
    fullBank,
    installing,
    error,
    soundFor,
    setSound,
    ensure,
    release,
    installFull,
  };
}
