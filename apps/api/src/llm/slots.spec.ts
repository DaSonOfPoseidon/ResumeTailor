import { Slots } from './slots.js';

// Lets every promise that can settle do so
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('Slots', () => {
  it('lets in as many as the limit, then one per release, first come first served', async () => {
    const slots = new Slots();
    const order: number[] = [];
    const releases: (() => void)[] = [];
    for (let i = 0; i < 4; i += 1) {
      void slots.acquire('m', 2).then((release) => {
        order.push(i);
        releases.push(release);
      });
    }
    await settle();
    expect(order).toEqual([0, 1]);

    releases[0]!();
    await settle();
    expect(order).toEqual([0, 1, 2]);
    releases[1]!();
    await settle();
    expect(order).toEqual([0, 1, 2, 3]);
  });

  it('counts a release once, and keeps keys apart', async () => {
    const slots = new Slots();
    const first = await slots.acquire('a', 1);
    await slots.acquire('b', 1);
    let entered = 0;
    void slots.acquire('a', 1).then(() => (entered += 1));
    void slots.acquire('a', 1).then(() => (entered += 1));

    first();
    first();
    await settle();

    expect(entered).toBe(1);
  });

  it('gives up waiting when cancelled, and does not hand that one a slot', async () => {
    const slots = new Slots();
    const release = await slots.acquire('m', 1);
    const controller = new AbortController();
    const cancelled = slots.acquire('m', 1, controller.signal);
    let entered = false;
    void slots.acquire('m', 1).then(() => (entered = true));

    controller.abort(new Error('stop'));
    await expect(cancelled).rejects.toThrow('stop');
    release();
    await settle();

    expect(entered).toBe(true);
    await expect(slots.acquire('m', 1, controller.signal)).rejects.toThrow('stop');
  });

  it('a raised limit lets several waiters in at once', async () => {
    const slots = new Slots();
    const release = await slots.acquire('m', 1);
    let entered = 0;
    for (let i = 0; i < 3; i += 1) {
      void slots.acquire('m', 3).then(() => (entered += 1));
    }
    await settle();
    expect(entered).toBe(2);
    release();
    await settle();
    expect(entered).toBe(3);
  });
});
