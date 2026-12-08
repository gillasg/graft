// The pace for google.search from the user's browser: bursts trigger Google's bot checks, so at
// most BURST_CONCURRENT queries run at once and at most BURST_LIMIT start in any BURST_WINDOW_MS.
// A query past either limit waits its turn; the caller is told how long it waited.

export const BURST_CONCURRENT = 2;
export const BURST_LIMIT = 6;
export const BURST_WINDOW_MS = 30_000;

export interface BurstClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: BurstClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
};

export class BurstWindow {
  private running = 0;
  private starts: number[] = [];
  private waiting: (() => void)[] = [];

  constructor(private readonly clock: BurstClock = realClock) {}

  /** Runs task inside the window; resolves with its value and how long it waited to start. */
  async run<T>(task: () => Promise<T>): Promise<{ value: T; waitedMs: number }> {
    const asked = this.clock.now();
    await this.slot();
    const waitedMs = this.clock.now() - asked;
    try {
      return { value: await task(), waitedMs };
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  private async slot(): Promise<void> {
    while (this.running >= BURST_CONCURRENT)
      await new Promise<void>((done) => this.waiting.push(done));
    this.running += 1;
    for (;;) {
      const now = this.clock.now();
      this.starts = this.starts.filter((at) => now - at < BURST_WINDOW_MS);
      if (this.starts.length < BURST_LIMIT) break;
      await this.clock.sleep(this.starts[0]! + BURST_WINDOW_MS - now);
    }
    this.starts.push(this.clock.now());
  }
}
