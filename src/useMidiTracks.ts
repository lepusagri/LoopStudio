import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createMidiPlayer, timeline, type MidiBytes, type MidiSong, type TimedMessage } from './midiSong';
import { midiOutputPossible, sendMidi, type MidiOutPrefs } from './midiOutput';
import type { ScoreSync } from './scoreSync';
import { createPlaybackClock, type PlaybackClock } from './playbackClock';

/** How often playback is checked for messages to send. */
const TICK_MS = 5;

export type MidiTracksState = {
  /** The song has tracks and this device sends them. */
  active: boolean;
  /** Output names of the song's tracks without a port on this device. */
  unmapped: string[];
  error: string;
  /** Time (ms) of the last batch sent, for a short flash of the indicator; outside React state. */
  pulse: PlaybackClock;
};

/**
 * Sends the song's MIDI tracks to their outputs while the recording plays. Each output sends
 * its own lead time earlier (converted to recording time with the practice speed).
 */
export function useMidiTracks(options: {
  song: MidiSong | null;
  sync: ScoreSync | null | undefined;
  prefs: MidiOutPrefs;
  speed: number;
  /** False while another device leads the band session and this one should stay silent. */
  allowed: boolean;
  position: () => number;
  isPlaying: () => boolean;
  /** Changes when another song opens (the devices' state is unknown then). */
  songKey: string | null;
}): MidiTracksState {
  const { song, sync, prefs, speed, allowed, songKey } = options;
  const [error, setError] = useState('');
  const pulse = useMemo(() => createPlaybackClock(0), []);
  const live = useRef(options);
  useLayoutEffect(() => {
    live.current = options;
  });
  const active = !!song?.tracks.length && prefs.enabled && allowed && midiOutputPossible;
  const list = useMemo<TimedMessage[]>(() => {
    if (!song || !active) return [];
    const leads = song.tracks.map((track) => ((prefs.lead[track.output] ?? 0) / 1000) * speed);
    const messages = timeline({ song, sync });
    if (!leads.some((x) => x > 0)) return messages;
    return messages
      .map((m) => ({ ...m, time: m.time - leads[m.track] }))
      .sort((a, b) => a.time - b.time || (a.kind === 'off' ? -1 : b.kind === 'off' ? 1 : 0));
  }, [song, sync, active, prefs.lead, speed]);

  const player = useRef<ReturnType<typeof createMidiPlayer> | null>(null);
  // The player lives as long as the component; it reads the current song and ports when it sends.
  useEffect(() => {
    const created = createMidiPlayer((track: number, messages: MidiBytes[]) => {
      const { song: current, prefs: now } = live.current;
      const output = current?.tracks[track]?.output ?? '';
      const port = now.ports[output];
      if (!port) return;
      pulse.set(Date.now());
      sendMidi(port, messages).then(
        () => setError(''),
        (e) => setError(String(e)),
      );
    });
    player.current = created;
    return () => {
      created.stop();
      player.current = null;
    };
  }, [pulse]);

  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    const fresh = lastKey.current !== songKey;
    lastKey.current = songKey;
    player.current?.load(list, fresh);
  }, [list, songKey]);

  useEffect(() => {
    if (!active) {
      player.current?.stop();
      return;
    }
    const id = setInterval(() => {
      const { position, isPlaying, prefs: now } = live.current;
      player.current?.update(position(), isPlaying(), now.chase);
    }, TICK_MS);
    return () => {
      clearInterval(id);
      player.current?.stop();
    };
  }, [active]);

  const unmapped = useMemo(
    () => [...new Set((song?.tracks ?? []).map((t) => t.output))].filter((name) => !prefs.ports[name]),
    [song, prefs.ports],
  );
  return { active, unmapped, error: active ? error : '', pulse };
}
