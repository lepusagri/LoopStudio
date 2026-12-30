import { describe, expect, it } from 'vitest';
import { BandClient, ClockEstimator, hubUrl, sampleFromPong, typedAddress, type BandStats } from './bandSync';

describe('clock offset', () => {
  it('takes the hub time at the middle of the round trip', () => {
    // Local clock 1000 ms behind the hub, 10 ms each way.
    expect(sampleFromPong(5000, 6010, 5020)).toEqual({ rtt: 20, offset: 1000 });
  });

  it('trusts the fastest round trips and ignores slow outliers', () => {
    const clock = new ClockEstimator(30, 5);
    const offsets = [1000, 1001, 999, 1000.5, 1000];
    offsets.forEach((offset, i) => clock.add({ rtt: 4 + i * 0.1, offset }));
    // A late answer (power saving): asymmetric delays shift its offset a lot.
    clock.add({ rtt: 180, offset: 1080 });
    clock.add({ rtt: 95, offset: 950 });
    const estimate = clock.estimate()!;
    expect(estimate.offset).toBe(1000);
    expect(estimate.rtt).toBe(4);
    expect(estimate.spread).toBe(2);
    expect(estimate.samples).toBe(7);
  });

  it('forgets old samples so a drifting clock is followed', () => {
    const clock = new ClockEstimator(3, 3);
    for (const offset of [10, 10, 10, 20, 20, 20]) clock.add({ rtt: 5, offset });
    expect(clock.estimate()!.offset).toBe(20);
  });

  it('rejects broken samples', () => {
    const clock = new ClockEstimator();
    clock.add({ rtt: -1, offset: 3 });
    clock.add({ rtt: Number.NaN, offset: 3 });
    expect(clock.estimate()).toBeNull();
  });
});

describe('hub address', () => {
  it('accepts an address with or without port', () => {
    expect(hubUrl('192.168.1.20')).toBe('ws://192.168.1.20:47800/session');
    expect(hubUrl(' 192.168.1.20:5000 ')).toBe('ws://192.168.1.20:5000/session');
    expect(hubUrl('ws://10.0.0.2:1/x')).toBe('ws://10.0.0.2:1/x');
    expect(hubUrl('  ')).toBeNull();
  });

  it('turns the comma of the German number pad into a dot', () => {
    expect(typedAddress('192,168,1,')).toBe('192.168.1.');
    expect(typedAddress('192.168.1.20:47800')).toBe('192.168.1.20:47800');
  });
});

describe('client', () => {
  it('estimates the session clock from pongs and measures heartbeat delay', () => {
    let local = 0;
    let stats: BandStats | null = null;
    const client = new BandClient(
      'ws://x',
      'Test',
      (s) => (stats = s),
      () => local,
    );
    client.receive(JSON.stringify({ type: 'pong', t0: 100, ts: 2105 }), 110);
    expect(stats!.estimate!.offset).toBe(2000);
    local = 500;
    expect(client.sessionNow()).toBe(2500);
    // Heartbeat stamped at session time 2600, arrives at local 603 → 3 ms late.
    client.receive(JSON.stringify({ type: 'heartbeat', ts: 2600, seq: 1 }), 603);
    expect(stats!.heartbeatDelay).toBe(3);
    client.receive('not json', 700);
  });
});

describe('client messages', () => {
  it('passes project messages on and knows the hub file address', () => {
    const client = new BandClient(
      'ws://192.168.1.67:47800/session',
      'Test',
      () => {},
      () => 0,
    );
    const seen: string[] = [];
    client.onMessage = (message) => seen.push(message.type);
    client.receive(JSON.stringify({ type: 'welcome', hubTime: 1 }), 0);
    client.receive(JSON.stringify({ type: 'heartbeat', ts: 5 }), 0);
    client.receive(JSON.stringify({ type: 'project.open', key: 'abc', files: [] }), 0);
    expect(seen).toEqual(['project.open']);
    expect(client.httpBase()).toBe('http://192.168.1.67:47800');
  });
});
