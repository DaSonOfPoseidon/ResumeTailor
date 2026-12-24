import { createHash } from 'node:crypto';
import { Client, Pool } from 'pg';
import type { BackupManifest } from '@resumetailor/shared';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { validateDatabase } from './validate.js';
import { runMigrations } from './migrate.js';

const original = Client.prototype.query;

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

  describe('stored files', () => {
    const [A, B, C] = ['1', '2', '3'].map((n) => `${n.repeat(8)}-1111-4111-8111-111111111111`);
    const sha = (text: string) => createHash('sha256').update(text).digest('hex');
    // `recorded` is the sha256 column, which can disagree with the bytes
    const insert = (id: string, bytes: string, recorded = sha(bytes)) =>
      scratch.query(
        `INSERT INTO stored_file (id, kind, mime, bytes, sha256, size)
         VALUES ($1, 'import_source', 'application/pdf', $2, $3, $4)`,
        [id, Buffer.from(bytes), recorded, bytes.length],
      );
    afterEach(async () => {
      await scratch.query('DELETE FROM stored_file');
    });

    it('is ok when every hash matches', async () => {
      await insert(A!, 'aaa');
      const report = await validateDatabase(
        scratchUrl,
        manifest(await manifestCounts(), { [A!]: sha('aaa') }),
      );
      expect(report).toMatchObject({ ok: true, hashMismatches: [] });
    });

    it('reports a file that changed, and one that only the manifest has', async () => {
      await insert(A!, 'aaa');
      await insert(B!, 'bbb');
      const report = await validateDatabase(
        scratchUrl,
        manifest(await manifestCounts(), { [A!]: sha('aaa'), [B!]: sha('old'), [C!]: sha('ccc') }),
      );
      expect(report.ok).toBe(false);
      expect(report.hashMismatches.sort()).toEqual([B, C]);
    });

    it('checks the bytes, not only the hash stored beside them', async () => {
      await insert(A!, 'damaged', sha('aaa'));
      const report = await validateDatabase(
        scratchUrl,
        manifest(await manifestCounts(), { [A!]: sha('aaa') }),
      );
      expect(report.hashMismatches).toEqual([A]);
    });

    it('does not load the bytes of the files it reads', async () => {
      await insert(A!, 'aaa');
      const selects: string[] = [];
      const query = vi.spyOn(Client.prototype, 'query').mockImplementation(function (
        this: Client,
        ...args: unknown[]
      ) {
        const [first] = args as [string | { text?: string }];
        selects.push(typeof first === 'string' ? first : (first.text ?? ''));
        return (original as (...all: unknown[]) => unknown).apply(this, args) as never;
      });
      try {
        await validateDatabase(scratchUrl);
      } finally {
        query.mockRestore();
      }
      const files = selects.filter((text) => text.includes('"stored_file"'));
      expect(files.length).toBeGreaterThan(0);
      expect(files.join('\n')).not.toContain('"bytes"');
    });
  });

  it('works with a SELECT-only role (rt_backup) on the migrated database', async () => {
    const report = await validateDatabase(testDb.urls.rt_backup);
    expect(report.ok).toBe(true);
  });

  // last: a version and its file can't be deleted again
  it('reads every row of a finalized version and names the one that its schema refuses', async () => {
    const { rows } = await scratch.query<{ id: string }>(
      `WITH posting AS (INSERT INTO job_posting DEFAULT VALUES RETURNING id),
         revision AS (
           INSERT INTO job_posting_revision (job_posting_id, number, raw, text, flags)
           SELECT id, 1, 'x', 'x', '[]' FROM posting RETURNING id),
         made AS (
           INSERT INTO application (job_posting_revision_id) SELECT id FROM revision
           RETURNING id, job_posting_revision_id),
         draft AS (
           INSERT INTO document_draft (application_id, job_posting_revision_id, document)
           SELECT id, job_posting_revision_id, $1 FROM made
           RETURNING id, application_id, job_posting_revision_id),
         template AS (
           INSERT INTO template_version (name, number, source, sha256, renderer_version)
           VALUES ('v', 1, 'x', 'y', 'z') RETURNING id),
         file AS (
           INSERT INTO stored_file (kind, mime, bytes, sha256, size, version_owned)
           VALUES ('version_pdf', 'application/pdf', 'x', 'y', 1, true) RETURNING id)
       INSERT INTO document_version (application_id, draft_id, number, draft_revision, basis_sha256,
         document, evidence, job_posting_revision_id, posting_text_sha256, template_version_id,
         renderer_version, validation, models, file_id)
       SELECT draft.application_id, draft.id, 1, 1, 'b', $1, '{"schemaVersion": 2}',
         draft.job_posting_revision_id, 'x', template.id, 'x', '{"schemaVersion": 1, "units": []}',
         '{"schemaVersion": 1, "calls": []}', file.id FROM draft, template, file
       RETURNING id`,
      [
        JSON.stringify({
          schemaVersion: 1,
          header: { name: 'Alex Example', emails: [], phones: [], addressLines: [], urls: [] },
          sections: [],
          pageTarget: 1,
        }),
      ],
    );
    const report = await validateDatabase(scratchUrl);
    expect(report.tableErrors).toEqual([
      { table: 'document_version', rowId: rows[0].id, error: expect.stringMatching(/entries/) },
    ]);
  });
});
