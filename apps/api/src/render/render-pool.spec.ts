import { RenderBusyError, RenderCancelledError, RenderPool } from './render-pool.js';

// a task that the test ends itself
function held() {
  let finish!: () => void;
  let signal: AbortSignal | undefined;
  const done = new Promise<void>((resolve) => (finish = resolve));
  return {
    finish,
    started: () => signal !== undefined,
    aborted: () => signal?.aborted === true,
    task: async (abort: AbortSignal) => {
      signal = abort;
      await done;
      return 'done';
    },
  };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

it('runs two at once and the next when one is done', async () => {
  const pool = new RenderPool();
  const [a, b, c] = [held(), held(), held()];
  const runs = [a, b, c].map((job) => pool.run(null, job.task));
  await tick();
  expect([a.started(), b.started(), c.started()]).toEqual([true, true, false]);

  a.finish();
  await tick();
  expect(c.started()).toBe(true);
  b.finish();
  c.finish();
  await expect(Promise.all(runs)).resolves.toEqual(['done', 'done', 'done']);
});

it('cancels the older run of a key, whether it is running or waiting', async () => {
  const pool = new RenderPool(1);
  const [a, b, c, other] = [held(), held(), held(), held()];
  const first = pool.run('draft', a.task);
  const unrelated = pool.run('another', other.task);
  await tick();
  const second = pool.run('draft', b.task);
  await expect.poll(a.aborted).toBe(true);
  const third = pool.run('draft', c.task);

  // the running one only ends once its task does
  a.finish();
  await expect(first).rejects.toThrow(RenderCancelledError);
  await expect(second).rejects.toThrow(RenderCancelledError);
  await tick();
  other.finish();
  c.finish();
  await expect(unrelated).resolves.toBe('done');
  await expect(third).resolves.toBe('done');
  expect(b.started()).toBe(false);
});

it('refuses more than it can queue, and takes work again afterwards', async () => {
  const pool = new RenderPool(1, 2);
  const jobs = [held(), held(), held()];
  const runs = jobs.map((job, index) => pool.run(`${index}`, job.task));

  await expect(pool.run(null, held().task)).rejects.toThrow(RenderBusyError);
  // a newer run of a waiting key takes its place
  const replacement = held();
  const replaced = pool.run('2', replacement.task);
  await expect(runs[2]).rejects.toThrow(RenderCancelledError);
  for (const job of [...jobs, replacement]) {
    job.finish();
  }
  await expect(Promise.all([runs[0], runs[1], replaced])).resolves.toHaveLength(3);
  const later = held();
  later.finish();
  await expect(pool.run(null, later.task)).resolves.toBe('done');
});

it('gives the slot back when a task fails', async () => {
  const pool = new RenderPool(1);

  await expect(pool.run('a', () => Promise.reject(new Error('broken')))).rejects.toThrow('broken');
  await expect(pool.run('a', () => Promise.resolve(1))).resolves.toBe(1);
});
