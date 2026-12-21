import { Pool } from 'pg';
import type { BackupManifest } from '@resumetailor/shared';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { validateDatabase } from './validate.js';
import { runMigrations } from './migrate.js';

let testDb: TestDb;
// the scratch database the restore check works in: created and owned by rt_verify, like a restored dump
let scratchUrl: string;
let scratch: Pool;

const withDatabase = (url: string, database: string) => {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
};

function manifest(counts: Record<string, number>, storedFiles = {}): BackupManifest {
  return {
    createdAt: '2026-12-17T00:00:00Z',
    snapshotId: '00000003-0000001B-1',
    migration: { drizzle: '0000', pgboss: 1 },
    counts,
    storedFiles,
  };
}

// The manifest counts exactly as backup.sh builds them (master plan, Task 12 step 2), run on the
// scratch database: schema.table for every base table in public and pgboss
async function manifestCounts(): Promise<Record<string, number>> {
  const { rows } = await scratch.query<{ counts: Record<string, number> }>(
    `SELECT json_object_agg(table_schema||'.'||table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint) AS counts
     FROM information_schema.tables WHERE table_schema IN ('public','pgboss') AND table_type='BASE TABLE'`,
  );
  return rows[0].counts;
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  const verify = new Pool({ connectionString: testDb.urls.rt_verify });
  try {
    await verify.query('CREATE DATABASE scratch');
  } finally {
    await verify.end();
  }
  scratchUrl = withDatabase(testDb.urls.rt_verify, 'scratch');
  await runMigrations(scratchUrl);
  scratch = new Pool({ connectionString: scratchUrl });
}, 240_000);

afterAll(async () => {
  await scratch?.end();
  await testDb?.stop();
});

beforeEach(async () => {
  await scratch.query('DELETE FROM backup_run');
});

describe('validateDatabase', () => {
  it('is ok on valid data', async () => {
    await scratch.query(
      `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'succeeded', '{"sizeBytes": 5}')`,
    );
    const report = await validateDatabase(scratchUrl);
    expect(report).toEqual({ ok: true, tableErrors: [], countMismatches: [], hashMismatches: [] });
  });

  it('flags a row whose JSONB violates its schema (inserted as superuser)', async () => {
    const { rows } = await scratch.query<{ id: string }>(
      `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'failed', '{"sizeBytes": "big"}') RETURNING id`,
    );
    const report = await validateDatabase(scratchUrl);
    expect(report.ok).toBe(false);
    expect(report.tableErrors).toHaveLength(1);
    expect(report.tableErrors[0]).toMatchObject({ table: 'backup_run', rowId: rows[0].id });
    expect(report.tableErrors[0].error).toMatch(/sizeBytes/);
  });

  it('finds the bad row past the first batch of 500, and reports every bad row', async () => {
    await scratch.query(
      `INSERT INTO backup_run (kind, status, details)
       SELECT 'backup', 'succeeded', '{}' FROM generate_series(1, 1200)`,
    );
    const { rows } = await scratch.query<{ id: string }>(
      `INSERT INTO backup_run (kind, status, details)
       SELECT 'verify', 'failed', '{"counts": {"a": "x"}}' FROM generate_series(1, 2) RETURNING id`,
    );
    const report = await validateDatabase(scratchUrl);
    expect(report.ok).toBe(false);
    expect(report.tableErrors.map((e) => e.rowId).sort()).toEqual(rows.map((r) => r.id).sort());
  });

  it('reports count mismatches against a manifest', async () => {
    await scratch.query(
      `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'succeeded', '{}')`,
    );
    const counts = await manifestCounts();
    const report = await validateDatabase(
      scratchUrl,
      manifest({ ...counts, 'public.backup_run': 3 }),
    );
    expect(report.ok).toBe(false);
    expect(report.countMismatches).toEqual([
      { table: 'public.backup_run', expected: 3, actual: 1 },
    ]);
  });

  it('is ok on a manifest in the exact shape backup.sh writes (schema.table, public and pgboss)', async () => {
    await scratch.query(
      `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'succeeded', '{}')`,
    );
    const counts = await manifestCounts();
    expect(counts).toHaveProperty('public.backup_run', 1);
    expect(counts).toHaveProperty(['pgboss.queue']);
    expect(counts['pgboss.queue']).toBeGreaterThan(0);
    const report = await validateDatabase(scratchUrl, manifest(counts));
    expect(report).toEqual({ ok: true, tableErrors: [], countMismatches: [], hashMismatches: [] });
  });

  it('reports a pgboss table whose rows differ from the manifest', async () => {
    const counts = await manifestCounts();
    const report = await validateDatabase(
      scratchUrl,
      manifest({ ...counts, 'pgboss.queue': counts['pgboss.queue'] + 1 }),
    );
    expect(report.countMismatches).toEqual([
      {
        table: 'pgboss.queue',
        expected: counts['pgboss.queue'] + 1,
        actual: counts['pgboss.queue'],
      },
    ]);
  });

  it('treats a table the manifest lacks as 0 and reports it when it holds rows', async () => {
    await scratch.query(
      `INSERT INTO backup_run (kind, status, details) VALUES ('backup', 'succeeded', '{}')`,
    );
    const counts = await manifestCounts();
    delete counts['public.backup_run'];
    const report = await validateDatabase(scratchUrl, manifest(counts));
    expect(report.countMismatches).toEqual([
      { table: 'public.backup_run', expected: 0, actual: 1 },
    ]);
  });

  describe('stored_file hashes (the table arrives in a later phase)', () => {
    beforeEach(async () => {
      await scratch.query('CREATE TABLE stored_file (id uuid PRIMARY KEY, sha256 text NOT NULL)');
    });
    afterEach(async () => {
      await scratch.query('DROP TABLE stored_file');
    });

    it('compares sha256 values with the manifest when the table exists', async () => {
      const a = '11111111-1111-4111-8111-111111111111';
      const b = '22222222-2222-4222-8222-222222222222';
      const c = '33333333-3333-4333-8333-333333333333';
      await scratch.query(`INSERT INTO stored_file VALUES ($1, 'aaa'), ($2, 'bbb')`, [a, b]);
      const report = await validateDatabase(
        scratchUrl,
        manifest(
          { ...(await manifestCounts()), 'public.stored_file': 2 },
          { [a]: 'aaa', [b]: 'changed', [c]: 'ccc' },
        ),
      );
      expect(report.ok).toBe(false);
      expect(report.hashMismatches.sort()).toEqual([b, c].sort());
    });

    it('is ok when every hash matches', async () => {
      const a = '11111111-1111-4111-8111-111111111111';
      await scratch.query(`INSERT INTO stored_file VALUES ($1, 'aaa')`, [a]);
      const report = await validateDatabase(
        scratchUrl,
        manifest(await manifestCounts(), { [a]: 'aaa' }),
      );
      expect(report.ok).toBe(true);
    });
  });

  it('works with a SELECT-only role (rt_backup) on the migrated database', async () => {
    const report = await validateDatabase(testDb.urls.rt_backup);
    expect(report.ok).toBe(true);
  });
});
