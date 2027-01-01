/** Settings both solo games share: when the piece is played, what plays along, and hearing one's own guitar. */
import { useEffect, useRef } from 'react';
import { Choice } from './EarGame';
import type { SongKind } from './earBand';
import { AUTO_LISTEN, REVEAL, type EarPrefs, type EarVoice } from './earPrefs';
import { t } from './i18n';
import { describeTrigger, type MidiTrigger } from './midiControl';

type Props = { prefs: EarPrefs; change: (part: Partial<EarPrefs>) => void };

export function HearMyself({ prefs, change }: Props) {
  return (
    <>
      <div className="ear-row">
        <span>{t('Hear my guitar')}</span>
        <Choice
          label={t('Hear my guitar')}
          value={prefs.monitor ? 'on' : 'off'}
          options={[
            ['on', t('With effects')],
            ['off', t('Off')],
          ]}
          onChange={(value) => change({ monitor: value === 'on' })}
        />
      </div>
      <p>
        {t(
          'With the effect chain set for this loop or song. Switch it off if you already hear yourself through the interface or an amp, or if you play into a microphone without headphones.',
        )}
      </p>
    </>
  );
}

/** A foot switch that plays the piece, as the games need it. */
export type ListenSwitch = {
  trigger: MidiTrigger | null;
  /** MIDI works on this device. */
  available: boolean;
  devices: string[];
  learning: boolean;
  onLearn: (on: boolean) => void;
  onRemove: () => void;
  /** What the switch does; the game on the screen fills it in. */
  press: { current: (() => void) | null };
};
export function Listening({ prefs, change, midi }: Props & { midi: ListenSwitch }) {
  return (
    <>
      <div className="ear-row">
        <span>{t('Play the piece by itself')}</span>
        <Choice
          label={t('Play the piece by itself')}
          value={String(prefs.autoListen)}
          options={AUTO_LISTEN.map((n) => [String(n), n ? String(n) : t('Off')] as const)}
          onChange={(value) => change({ autoListen: Number(value) })}
        />
      </div>
      <p>
        {t(
          'Once for every new piece, and again after so many failures, as soon as your guitar is still. Then it goes on without a click.',
        )}
      </p>
      <div className="ear-row">
        <span>{t('Tell the note after')}</span>
        <Choice
          label={t('Tell the note after')}
          value={String(prefs.reveal)}
          options={REVEAL.map((n) => [String(n), n ? t('{n} s', { n }) : t('Never')] as const)}
          onChange={(value) => change({ reveal: Number(value) })}
        />
      </div>
      <p>{t('While you search without a beat: its name, and its place on the fretboard.')}</p>
      {midi.available && (
        <>
          <div className="ear-row">
            <span>{t('Listen with a foot switch')}</span>
            <span className="ear-learn">
              <output>
                {midi.learning
                  ? t('Press a control …')
                  : midi.trigger
                    ? describeTrigger(midi.trigger)
                    : t('None')}
              </output>
              <button type="button" aria-pressed={midi.learning} onClick={() => midi.onLearn(!midi.learning)}>
                {midi.learning ? t('Cancel') : t('Assign')}
              </button>
              {midi.trigger && !midi.learning && (
                <button type="button" onClick={midi.onRemove}>
                  {t('Remove')}
                </button>
              )}
            </span>
          </div>
          <p>
            {midi.learning && !midi.devices.length
              ? t('No MIDI device found. Plug one in; it is detected automatically.')
              : t(
                  'In the games this MIDI switch only plays the piece. Elsewhere it does what it did before.',
                )}
          </p>
        </>
      )}
    </>
  );
}

/** The latest shift of the sounds, to be read whenever one begins. */
export function useShift(semitones: number) {
  const shift = useRef(semitones);
  useEffect(() => {
    shift.current = semitones;
  }, [semitones]);
  return shift;
}

/** `away`: how far the song lies off one's guitar; without a difference there is nothing to choose. */
export function VoiceChoice({
  away,
  voice,
  onVoice,
}: {
  away: number;
  voice: EarVoice;
  onVoice: (voice: EarVoice) => void;
}) {
  if (!away) return null;
  return (
    <>
      <div className="ear-row">
        <span>{t('The game sounds like')}</span>
        <Choice
          label={t('The game sounds like')}
          value={voice}
          options={[
            ['song', t('The song')],
            ['guitar', t('My guitar')],
          ]}
          onChange={onVoice}
        />
      </div>
      <p>
        {t(
          'The song: in the tuning of the score and at the pitch you set for practising. This changes only what you hear; the names, the frets and what the game expects from your guitar stay. Kept with this song.',
        )}
      </p>
    </>
  );
}

export function Accompaniment({ prefs, song, change }: Props & { song: SongKind }) {
  return (
    <>
      <div className="ear-row">
        <span>{t('Plays along in time')}</span>
        <Choice
          label={t('Plays along in time')}
          value={prefs.backing}
          options={[
            ['song', t('Recording')],
            ['clicks', t('Clicks only')],
            ['chords', t('Chords')],
          ]}
          onChange={(backing) => change({ backing })}
        />
      </div>
      {prefs.backing === 'song' && (
        <p>
          {song === 'apart'
            ? t(
                'The recording plays at the game’s tempo, with its guitar very quiet. Its pitch is the one you set for practising.',
              )
            : song === 'mixed'
              ? t(
                  'The recording plays at the game’s tempo. Separate its tracks in the preparation, and its guitar becomes very quiet. Its pitch is the one you set for practising.',
                )
              : t('Only clicks for now: this needs a recording that is matched with the score.')}
        </p>
      )}
    </>
  );
}

/** Why the guitar cannot be heard, and how to open the audio engine again. */
export type EngineProblem = { text: string; reason?: string; restart?: () => void };
export function NoEngine({ problem }: { problem: EngineProblem | null }) {
  if (!problem?.restart) return null;
  return (
    <div className="ear-error">
      {problem.reason && <p>{problem.reason}</p>}
      <button type="button" className="ear-restart" onClick={problem.restart}>
        {t('Start the audio engine again')}
      </button>
    </div>
  );
}
