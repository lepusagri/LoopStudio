import { expect, it } from 'vitest';
import {
  defaultJamOptions,
  jacktripCommand,
  jamDisplay,
  lostPercent,
  recentCount,
  type JamStatus,
} from './jam';

const status: JamStatus = {
  peer: '84.152.17.3:4464',
  connected: true,
  peerStopped: false,
  sent: 100,
  received: 99,
  lost: 1,
  late: 0,
  overflow: 0,
  problem: null,
  bufferedMs: 8.6,
  underruns: 0,
  skips: 0,
};
const base = { session: 1, status, options: defaultJamOptions, recentUnderruns: 0, localPort: 4464 };

it('says what the session does', () => {
  expect(jamDisplay({ ...base, session: null })).toBeNull();
  expect(jamDisplay(base)).toEqual({ tone: 'ok', text: 'Jam · connected with 84.152.17.3 · 9 ms' });
  expect(jamDisplay({ ...base, status: null })?.text).toBe('Jam · connecting to  …');
  const waiting = jamDisplay({ ...base, status: null, options: { ...defaultJamOptions, role: 'server' } });
  expect(waiting).toEqual({ tone: 'idle', text: 'Jam · waiting for the other side (port 4464)' });
  expect(jamDisplay({ ...base, status: { ...status, connected: false } })?.tone).toBe('error');
  expect(jamDisplay({ ...base, recentUnderruns: 4 })?.tone).toBe('warn');
  expect(jamDisplay({ ...base, status: { ...status, problem: 'rate' } })?.text).toBe('Jam · rate');
});

it('counts the dropouts of the last ten seconds', () => {
  const history = [
    { at: 0, count: 2 },
    { at: 5_000, count: 3 },
    { at: 12_000, count: 7 },
  ];
  // From the last count before the window (2) to now (7).
  expect(recentCount(history, 12_000)).toBe(5);
  expect(recentCount(history, 30_000)).toBe(0);
  expect(lostPercent(status)).toBeCloseTo(1);
  expect(lostPercent(null)).toBe(0);
});

it('gives the JackTrip command for the other side', () => {
  expect(jacktripCommand(defaultJamOptions, 48000)).toBe('jacktrip -s --rtaudio -n 2 -T 48000 -F 128');
  expect(jacktripCommand({ ...defaultJamOptions, role: 'server', port: 5000, bits: 32 }, 44100)).toBe(
    'jacktrip -c <IP> --rtaudio -n 2 -T 44100 -F 128 -b 32 -P 5000',
  );
});
