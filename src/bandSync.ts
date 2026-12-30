/**
 * Band session client, prototype stage: connects to the hub on the master device, measures the
 * offset between this device's clock and the hub's (the session clock) and reports it.
 *
 * Offset from one ping: the client sends at local time t0, the hub answers with its time ts,
 * the answer arrives at local time t1. Assuming equal delays both ways,
 * offset = ts − (t0 + t1) / 2. WLAN delays vary a lot, so only the samples with the shortest
 * round trips count, and their median is the estimate.
 */

export const BAND_PORT = 47800;

export type ClockSample = { rtt: number; offset: number };
export type ClockEstimate = {
  /** Add to local performance.now() to get session time, in ms. */
  offset: number;
  /** Shortest round trip among the samples used, in ms. */
  rtt: number;
  /** Largest minus smallest offset among the samples used, in ms. */
  spread: number;
  samples: number;
};

export function sampleFromPong(t0: number, ts: number, t1: number): ClockSample {
  return { rtt: t1 - t0, offset: ts - (t0 + t1) / 2 };
}

function median(sorted: number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export class ClockEstimator {
  private samples: ClockSample[] = [];

  /**
   * @param keep how many recent samples to remember (clocks drift apart slowly, so old ones age out)
   * @param best how many of those with the shortest round trip form the estimate
   */
  constructor(
    private readonly keep = 30,
    private readonly best = 5,
  ) {}

  add(sample: ClockSample): void {
    if (!Number.isFinite(sample.rtt) || !Number.isFinite(sample.offset) || sample.rtt < 0) return;
    this.samples.push(sample);
    if (this.samples.length > this.keep) this.samples.shift();
  }

  reset(): void {
    this.samples = [];
  }

  estimate(): ClockEstimate | null {
    if (!this.samples.length) return null;
    const fastest = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, this.best);
    const offsets = fastest.map((s) => s.offset).sort((a, b) => a - b);
    return {
      offset: median(offsets),
      rtt: fastest[0].rtt,
      spread: offsets[offsets.length - 1] - offsets[0],
      samples: this.samples.length,
    };
  }
}

/** The number pad of a German iPhone has a comma but no dot: a typed comma becomes the dot of the address. */
export function typedAddress(text: string): string {
  return text.replace(/,/g, '.');
}

/** "192.168.1.20", "192.168.1.20:47800" or a full ws:// address → WebSocket URL of the hub. */
export function hubUrl(address: string): string | null {
  const text = address.trim();
  if (!text) return null;
  if (/^wss?:\/\//i.test(text)) return text;
  const withPort = /:\d+$/.test(text) ? text : `${text}:${BAND_PORT}`;
  return `ws://${withPort}/session`;
}

/** What a slave reports about the project the master shares. */
export type FollowReport = {
  projectKey: string | null;
  follow: 'loading' | 'ready' | 'error' | null;
  progress: number | null;
  /** Songs of the setlist already on this device, and how many it has. */
  setlistReady?: number;
  setlistTotal?: number;
};

export type BandMessage = { type: string; [key: string]: unknown };

export type BandStats = {
  state: 'connecting' | 'connected' | 'closed';
  estimate: ClockEstimate | null;
  /** How late the last heartbeat arrived, in session time (≈ one-way delay), in ms. */
  heartbeatDelay: number | null;
  /** Largest heartbeat delay of the last 20 heartbeats, in ms. */
  heartbeatDelayMax: number | null;
  error: string | null;
};

const BURST = 20;
const BURST_GAP = 50;
const PING_EVERY = 2000;

export class BandClient {
  private socket: WebSocket | null = null;
  private readonly clock = new ClockEstimator();
  private timers: ReturnType<typeof setTimeout>[] = [];
  private delays: number[] = [];
  private report: FollowReport | null = null;
  /** Called for messages other than clock messages (e.g. `project.open`). */
  onMessage: ((message: BandMessage) => void) | null = null;
  /** Called when the connection ends or could not be opened. */
  onClosed: (() => void) | null = null;
  private stats: BandStats = {
    state: 'connecting',
    estimate: null,
    heartbeatDelay: null,
    heartbeatDelayMax: null,
    error: null,
  };

  constructor(
    private readonly url: string,
    private readonly deviceName: string,
    private readonly onChange: (stats: BandStats) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  connect(): void {
    let socket: WebSocket;
    try {
      socket = new WebSocket(this.url);
    } catch (error) {
      this.update({ state: 'closed', error: String(error) });
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.update({ state: 'connected', error: null });
      this.send({ type: 'hello', v: 1, deviceName: this.deviceName });
      for (let i = 0; i < BURST; i++) this.timers.push(setTimeout(() => this.ping(), i * BURST_GAP));
      this.timers.push(
        setTimeout(() => {
          this.timers.push(setInterval(() => this.ping(), PING_EVERY));
        }, BURST * BURST_GAP),
      );
    };
    socket.onmessage = (event: MessageEvent) => this.receive(String(event.data), this.now());
    socket.onerror = () => this.update({ error: 'connection error' });
    socket.onclose = () => {
      this.clearTimers();
      this.update({ state: 'closed' });
      this.onClosed?.();
    };
  }

  close(): void {
    this.clearTimers();
    this.socket?.close();
    this.socket = null;
  }

  /** Reported to the hub with the next status message. */
  setReport(report: FollowReport | null): void {
    this.report = report;
  }

  /** HTTP address of the hub, for fetching project files. */
  httpBase(): string {
    const url = new URL(this.url);
    return `http://${url.host}`;
  }

  /** Current session time in ms, or null before the first measurement. */
  sessionNow(): number | null {
    const estimate = this.stats.estimate;
    return estimate ? this.now() + estimate.offset : null;
  }

  /** Handles one message from the hub; `arrived` is the local time it came in. */
  receive(data: string, arrived: number): void {
    let message: { type?: string; t0?: number; ts?: number; [key: string]: unknown };
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message.type === 'pong' && typeof message.t0 === 'number' && typeof message.ts === 'number') {
      this.clock.add(sampleFromPong(message.t0, message.ts, arrived));
      const estimate = this.clock.estimate();
      this.update({ estimate });
    } else if (message.type === 'heartbeat' && typeof message.ts === 'number' && this.stats.estimate) {
      const delay = arrived + this.stats.estimate.offset - message.ts;
      this.delays.push(delay);
      if (this.delays.length > 20) this.delays.shift();
      this.update({ heartbeatDelay: delay, heartbeatDelayMax: Math.max(...this.delays) });
      // The heartbeat cadence also carries the status report back to the hub.
      this.send({
        type: 'status',
        v: 1,
        rtt: this.stats.estimate.rtt,
        spread: this.stats.estimate.spread,
        samples: this.stats.estimate.samples,
        ...(this.report ?? {}),
      });
    } else if (message.type && message.type !== 'welcome' && message.type !== 'heartbeat') {
      this.onMessage?.(message as BandMessage);
    }
  }

  private ping(): void {
    this.send({ type: 'ping', v: 1, t0: this.now() });
  }

  /** Sends a message to the hub if connected. */
  send(message: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  private update(patch: Partial<BandStats>): void {
    this.stats = { ...this.stats, ...patch };
    this.onChange(this.stats);
  }

  private clearTimers(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }
}
