import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import type { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { createTestApp, testEnv } from '../../test/support/app.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let testDb: TestDb;
let admin: Pool;
let app: INestApplication;

// Inserts a backup_run row that finished `ageMs` ago, as the superuser (the host scripts use rt_backup)
async function run(
  kind: 'backup' | 'verify' | 'drill',
  status: 'succeeded' | 'failed',
  ageMs: number,
) {
  const finishedAt = new Date(Date.now() - ageMs);
  await admin.query(
    `INSERT INTO backup_run (kind, status, started_at, finished_at, details) VALUES ($1, $2, $3, $3, '{}')`,
    [kind, status, finishedAt],
  );
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  admin = new Pool({ connectionString: testDb.urls.superuser });
  app = await createTestApp(testEnv({ DATABASE_URL: testDb.urls.rt_app }), undefined, {
    database: true,
  });
}, 240_000);

afterAll(async () => {
  await app?.close();
  await admin?.end();
  await testDb?.stop();
});

beforeEach(async () => {
  await admin.query('DELETE FROM backup_run');
});

describe('GET /api/health', () => {
  const health = () => request(app.getHttpServer()).get('/api/health');

  it('503 with no backup_run rows', async () => {
    await health().expect(503, { status: 'degraded' });
  });

  it('503 while the database does not answer, with one query waiting however often it is asked', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'succeeded', DAY);
    const blocker = await admin.connect();
    try {
      await blocker.query('BEGIN; LOCK TABLE backup_run IN ACCESS EXCLUSIVE MODE');

      let answered = 0;
      const answers = Promise.all(
        Array.from({ length: 12 }, () =>
          health()
            .expect(503, { status: 'degraded' })
            .then(() => (answered += 1)),
        ),
      );
      // counted until the first answer, while all of them are held up
      const waiting: number[] = [];
      while (answered === 0) {
        const { rows } = await admin.query(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity
           WHERE wait_event_type = 'Lock' AND query LIKE '%backup_run%'`,
        );
        waiting.push(rows[0].waiting);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await answers;

      expect(Math.max(...waiting)).toBe(1);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    await health().expect(200);
  }, 15_000);

  it('200 with a backup 1h ago and verify 2 days ago', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'succeeded', 2 * DAY);
    await health().expect(200, { status: 'ok' });
  });

  it('503 when last backup is 37h old', async () => {
    await run('backup', 'succeeded', 37 * HOUR);
    await run('verify', 'succeeded', DAY);
    await health().expect(503, { status: 'degraded' });
  });

  it('ignores a failed backup when a recent one succeeded', async () => {
    await run('backup', 'succeeded', 2 * HOUR);
    await run('backup', 'failed', HOUR);
    await run('verify', 'succeeded', DAY);
    await health().expect(200, { status: 'ok' });
  });

  it('503 when only failed backups exist', async () => {
    await run('backup', 'failed', HOUR);
    await run('verify', 'succeeded', DAY);
    await health().expect(503, { status: 'degraded' });
  });

  it('503 when the last restore check is 9 days old', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'succeeded', 9 * DAY);
    await health().expect(503, { status: 'degraded' });
  });

  it('503 with no restore check at all', async () => {
    await run('backup', 'succeeded', HOUR);
    await health().expect(503, { status: 'degraded' });
  });

  it('503 when the latest verify failed even if an older one succeeded', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'succeeded', 3 * DAY);
    await run('verify', 'failed', DAY);
    await health().expect(503, { status: 'degraded' });
  });

  it('200 when a verify failed but a newer one succeeded', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'failed', 3 * DAY);
    await run('verify', 'succeeded', DAY);
    await health().expect(200, { status: 'ok' });
  });

  it('a recovery drill does not stand in for a restore check', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('drill', 'succeeded', HOUR);
    await health().expect(503, { status: 'degraded' });
  });

  it('503 body contains only {status}', async () => {
    await run('backup', 'failed', HOUR);
    const response = await health().expect(503);
    expect(response.body).toEqual({ status: 'degraded' });
    expect(Object.keys(response.body)).toEqual(['status']);
  });

  it('200 body contains only {status}', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'succeeded', DAY);
    const response = await health().expect(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('GET /api/health/live stays 200 whatever backup_run holds', async () => {
    await request(app.getHttpServer()).get('/api/health/live').expect(200, { status: 'ok' });
  });
});

describe('GET /api/health after the network lost its connections', () => {
  it('answers 503 while it is out, and 200 again on new connections', async () => {
    await run('backup', 'succeeded', HOUR);
    await run('verify', 'succeeded', DAY);
    const target = new URL(testDb.urls.rt_app);
    const pairs: [Socket, Socket][] = [];
    const proxy = createServer((client) => {
      const server = connect(Number(target.port), target.hostname);
      client.pipe(server).pipe(client);
      for (const socket of [client, server]) {
        socket.on('error', () => undefined);
        socket.on('close', () => [client, server].forEach((other) => other.destroy()));
      }
      pairs.push([client, server]);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const url = new URL(testDb.urls.rt_app);
    url.hostname = '127.0.0.1';
    url.port = String((proxy.address() as AddressInfo).port);
    const proxied = await createTestApp(testEnv({ DATABASE_URL: url.href }), undefined, {
      database: true,
    });
    try {
      const health = () => request(proxied.getHttpServer()).get('/api/health');
      await health().expect(200);

      // nothing gets through on the open connections any more, and nobody is told
      for (const [client, server] of pairs) {
        client.unpipe(server);
        server.unpipe(client);
      }

      await health().expect(503, { status: 'degraded' });
      await health().expect(200);
    } finally {
      for (const pair of pairs) {
        pair.forEach((socket) => socket.destroy());
      }
      await proxied.close();
      proxy.close();
    }
  }, 60_000);
});
