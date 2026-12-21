type Waiter = { limit: number; enter: () => void };

// Limits how many holders a key has at once; the rest wait their turn. It counts in memory, which is enough
// because there is one app process.
export class Slots {
  private readonly keys = new Map<string, { active: number; waiting: Waiter[] }>();

  // Waits until fewer than `limit` hold `key`, takes a slot and returns the function that gives it back.
  // Rejects with the signal's reason when it is aborted before that. Each caller brings the limit it knows,
  // so a changed one applies from the next caller on.
  async acquire(key: string, limit: number, signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    const state = this.keys.get(key) ?? { active: 0, waiting: [] };
    this.keys.set(key, state);
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        state.waiting.splice(state.waiting.indexOf(waiter), 1);
        this.admit(key);
        reject(signal!.reason);
      };
      const waiter: Waiter = {
        limit,
        enter: () => {
          signal?.removeEventListener('abort', onAbort);
          state.active += 1;
          resolve();
        },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      state.waiting.push(waiter);
      this.admit(key);
    });
    let held = true;
    return () => {
      if (held) {
        held = false;
        state.active -= 1;
        this.admit(key);
      }
    };
  }

  // Lets in waiters from the front of the queue while there is room for them
  private admit(key: string): void {
    const state = this.keys.get(key);
    if (state === undefined) {
      return;
    }
    while (state.waiting.length > 0 && state.active < state.waiting[0]!.limit) {
      state.waiting.shift()!.enter();
    }
    if (state.active === 0 && state.waiting.length === 0) {
      this.keys.delete(key);
    }
  }
}
