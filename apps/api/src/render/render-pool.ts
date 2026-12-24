import { Slots } from '../llm/slots.js';

export class RenderBusyError extends Error {
  constructor() {
    super('Too many resumes are being rendered. Try again in a moment.');
    this.name = 'RenderBusyError';
  }
}

export class RenderCancelledError extends Error {
  constructor() {
    super('A newer preview replaced this one');
    this.name = 'RenderCancelledError';
  }
}

// Runs a few renders at once and lets a few more wait. A run with a key replaces the older run of that key,
// whether that one is waiting or running, because nothing will show its result.
export class RenderPool {
  private readonly slots = new Slots();
  private readonly latest = new Map<string, AbortController>();
  private runs = 0;

  constructor(
    private readonly size = 2,
    private readonly maxWaiting = 16,
  ) {}

  async run<T>(key: string | null, task: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const older = key === null ? undefined : this.latest.get(key);
    if (older === undefined && this.runs >= this.size + this.maxWaiting) {
      throw new RenderBusyError();
    }
    older?.abort(new RenderCancelledError());
    if (key !== null) {
      this.latest.set(key, controller);
    }
    const { signal } = controller;
    this.runs += 1;
    try {
      const leave = await this.slots.acquire('render', this.size, signal);
      try {
        const result = await task(signal);
        signal.throwIfAborted();
        return result;
      } catch (error) {
        // a killed render failed because it was replaced
        signal.throwIfAborted();
        throw error;
      } finally {
        leave();
      }
    } finally {
      this.runs -= 1;
      if (key !== null && this.latest.get(key) === controller) {
        this.latest.delete(key);
      }
    }
  }
}
