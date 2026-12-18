import { Pool } from 'pg';
import { createBoss } from '../jobs/boss.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { applyRolesAndImmutability } from './immutability.js';
import { QUEUE_OPTIONS } from '../jobs/boss.js';
import { runMigrations, waitForBam } from './migrate.js';

let migrated: TestDb;
let unmigrated: TestDb;
const pools: Pool[] = [];

function poolFor(url: string): Pool {
  const pool = new Pool({ connectionString: url });
  pools.push(pool);
  return pool;
}

beforeAll(async () => {
  [migrated, unmigrated] = await Promise.all([startTestDb(), startTestDb()]);
  await migrated.migrate();
}, 240_000);

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await Promise.all([migrated?.stop(), unmigrated?.stop()]);
});

describe('rt_app', () => {
  it('cannot run DDL', async () => {
    const app = poolFor(migrated.urls.rt_app);
    await expect(app.query('CREATE TABLE x (id int)')).rejects.toThrow(/permission denied/);
    await expect(app.query('CREATE TABLE pgboss.x (id int)')).rejects.toThrow(/permission denied/);
  });

  it('can read backup_run but not insert into it', async () => {
    const app = poolFor(migrated.urls.rt_app);
    await expect(app.query('SELECT count(*) FROM backup_run')).resolves.toBeDefined();
    await expect(
      app.query(
        `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'succeeded', '{}')`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('cannot INSERT or UPDATE pgboss.bam', async () => {
    const app = poolFor(migrated.urls.rt_app);
    await expect(app.query('SELECT count(*) FROM pgboss.bam')).resolves.toBeDefined();
    await expect(app.query('INSERT INTO pgboss.bam DEFAULT VALUES')).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query(`UPDATE pgboss.bam SET name = name`)).rejects.toThrow(
      /permission denied/,
    );
  });

  it('may update only the four timestamp columns of pgboss.version', async () => {
    const app = poolFor(migrated.urls.rt_app);
    await expect(app.query('UPDATE pgboss.version SET cron_on = cron_on')).resolves.toBeDefined();
    await expect(app.query('UPDATE pgboss.version SET version = version')).rejects.toThrow(
      /permission denied/,
    );
  });

  it('starts pg-boss with migrate:false after runMigrations', async () => {
    const boss = createBoss(migrated.urls.rt_app);
    boss.on('error', () => undefined);
    await boss.start();
    await boss.stop({ graceful: false });
  });
});

describe('rt_backup', () => {
  it('can insert into backup_run and read pgboss and public tables, but not write elsewhere', async () => {
    const backup = poolFor(migrated.urls.rt_backup);
    await backup.query(
      `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'succeeded', '{}')`,
    );
    await expect(backup.query('SELECT count(*) FROM pgboss.job')).resolves.toBeDefined();
    await expect(backup.query('SELECT count(*) FROM prompt_version')).resolves.toBeDefined();
    await expect(backup.query('DELETE FROM backup_run')).rejects.toThrow(/permission denied/);
    await expect(backup.query('DELETE FROM prompt_version')).rejects.toThrow(/permission denied/);
  });
});

describe('pg_dump as rt_backup', () => {
  // what backup.sh runs: it must read every schema the dump touches (public, pgboss and drizzle)
  it('dumps the whole migrated database with exit 0', async () => {
    const { exitCode, output } = await migrated.exec(
      [
        'pg_dump',
        '-Fc',
        '-h',
        '127.0.0.1',
        '-U',
        'rt_backup',
        '-f',
        '/tmp/rt.dump',
        'resumetailor',
      ],
      { PGPASSWORD: decodeURIComponent(new URL(migrated.urls.rt_backup).password) },
    );
    expect(output).toBe('');
    expect(exitCode).toBe(0);
  });
});

describe('pg-boss without a migrated schema', () => {
  it('refuses to start as rt_app with migrate:false', async () => {
    const boss = createBoss(unmigrated.urls.rt_app);
    boss.on('error', () => undefined);
    await expect(boss.start()).rejects.toThrow();
    await boss.stop({ graceful: false }).catch(() => undefined);
  });
});

describe('runMigrations', () => {
  it('is idempotent', async () => {
    await expect(runMigrations(migrated.urls.rt_migrate)).resolves.toBeUndefined();
    await expect(runMigrations(migrated.urls.rt_migrate)).resolves.toBeUndefined();
  });

  it('creates every queue and leaves it usable by rt_app', async () => {
    const superuser = poolFor(migrated.urls.superuser);
    const { rows } = await superuser.query<{ name: string }>('SELECT name FROM pgboss.queue');
    expect(rows.map((row) => row.name)).toContain('workflow.advance');
    const app = poolFor(migrated.urls.rt_app);
    await expect(app.query('SELECT count(*) FROM pgboss.job')).resolves.toBeDefined();
  });

  it('applies changed queue options to a queue that already exists', async () => {
    const superuser = poolFor(migrated.urls.superuser);
    const read = async () => {
      const { rows } = await superuser.query<{ retry_limit: number; expire_seconds: number }>(
        `SELECT retry_limit, expire_seconds FROM pgboss.queue WHERE name = 'workflow.advance'`,
      );
      return rows[0];
    };
    // stands in for an older release that created the queue with other options
    await superuser.query(
      `UPDATE pgboss.queue SET retry_limit = 9, expire_seconds = 60 WHERE name = 'workflow.advance'`,
    );
    expect(await read()).toEqual({ retry_limit: 9, expire_seconds: 60 });
    await runMigrations(migrated.urls.rt_migrate);
    expect(await read()).toEqual({
      retry_limit: QUEUE_OPTIONS.retryLimit,
      expire_seconds: QUEUE_OPTIONS.expireInSeconds,
    });
  });

  it('applyRolesAndImmutability can be applied twice on a single connection', async () => {
    const migrate = poolFor(migrated.urls.rt_migrate);
    const client = await migrate.connect();
    try {
      await applyRolesAndImmutability(client);
      await applyRolesAndImmutability(client);
    } finally {
      client.release();
    }
  });
});

describe('waitForBam', () => {
  const status = (pending: number, inProgress = 0) => [
    { status: 'completed' as const, count: 4, lastCreatedOn: new Date() },
    ...(pending ? [{ status: 'pending' as const, count: pending, lastCreatedOn: new Date() }] : []),
    ...(inProgress
      ? [{ status: 'in_progress' as const, count: inProgress, lastCreatedOn: new Date() }]
      : []),
  ];

  it('returns at once when no command is pending or in progress', async () => {
    const getBamStatus = vi.fn().mockResolvedValue(status(0));
    await expect(waitForBam({ getBamStatus }, { timeoutMs: 1000, pollMs: 5 })).resolves.toBe(
      undefined,
    );
    expect(getBamStatus).toHaveBeenCalledTimes(1);
  });

  it('keeps polling while commands are pending or in progress', async () => {
    const getBamStatus = vi
      .fn()
      .mockResolvedValueOnce(status(2))
      .mockResolvedValueOnce(status(0, 1))
      .mockResolvedValue(status(0));
    await waitForBam({ getBamStatus }, { timeoutMs: 1000, pollMs: 5 });
    expect(getBamStatus).toHaveBeenCalledTimes(3);
  });

  it.each(['failed', 'rejected'])('throws at once when a command is %s', async (bad) => {
    const getBamStatus = vi
      .fn()
      .mockResolvedValue([...status(0), { status: bad, count: 2, lastCreatedOn: new Date() }]);
    await expect(waitForBam({ getBamStatus }, { timeoutMs: 1000, pollMs: 5 })).rejects.toThrow(
      new RegExp(`${bad}: 2`),
    );
    expect(getBamStatus).toHaveBeenCalledTimes(1);
  });

  it('throws on a failed command even while others are still pending', async () => {
    const getBamStatus = vi
      .fn()
      .mockResolvedValue([...status(1), { status: 'failed', count: 1, lastCreatedOn: new Date() }]);
    await expect(waitForBam({ getBamStatus }, { timeoutMs: 1000, pollMs: 5 })).rejects.toThrow(
      /failed: 1/,
    );
  });

  it('fails loudly, naming the commands left, when they do not finish in time', async () => {
    const getBamStatus = vi.fn().mockResolvedValue(status(3, 1));
    await expect(waitForBam({ getBamStatus }, { timeoutMs: 50, pollMs: 5 })).rejects.toThrow(
      /pending: 3, in_progress: 1/,
    );
  });
});
