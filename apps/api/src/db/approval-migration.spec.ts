import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { startTestDb, type TestDb } from '../../test/support/pg.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));
// the last migration before an approval named a model revision
const BEFORE = '0006_seed_scoring';

let testDb: TestDb;
let pool: Pool;
let folder: string;

// Migrates the database as it was then: a copy of the migrations whose journal stops at BEFORE
async function migrateToBefore(): Promise<void> {
  folder = await mkdtemp(join(tmpdir(), 'rt-migrations-'));
  await cp(MIGRATIONS, folder, { recursive: true });
  const path = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(path, 'utf8')) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === BEFORE);
  expect(last).toBeGreaterThan(-1);
  journal.entries = journal.entries.slice(0, last + 1);
  await writeFile(path, JSON.stringify(journal));
  await migrate(drizzle({ client: pool }), { migrationsFolder: folder });
}

beforeAll(async () => {
  testDb = await startTestDb();
  pool = new Pool({ connectionString: testDb.urls.rt_migrate, max: 1 });
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.stop();
  if (folder !== undefined) {
    await rm(folder, { recursive: true, force: true });
  }
});

it('does not carry an approval of a model config over as the approval of a revision', async () => {
  await migrateToBefore();
  const runId = randomUUID();
  await pool.query(
    `INSERT INTO workflow_run (id, kind, status) VALUES ($1, 'import', 'awaiting_user')`,
    [runId],
  );
  await pool.query(
    `INSERT INTO job_step (workflow_run_id, idx, name, status, approved_external_model_config_ids)
     VALUES ($1, 0, 'ask', 'awaiting_user', ARRAY[$2]::uuid[])`,
    [runId, randomUUID()],
  );

  await testDb.migrate();

  const { rows } = await pool.query<Record<string, unknown>>(
    'SELECT * FROM job_step WHERE workflow_run_id = $1',
    [runId],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ approved_external_revision_ids: [] });
  expect(rows[0]).not.toHaveProperty('approved_external_model_config_ids');
}, 120_000);
