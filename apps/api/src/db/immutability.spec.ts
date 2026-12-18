import { Pool } from 'pg';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { applyRolesAndImmutability, IMMUTABLE_TABLES } from './immutability.js';

let testDb: TestDb;
let owner: Pool;
let app: Pool;

// The immutable tables that Phase 1 creates
const existingImmutable = ['model_config_revision', 'prompt_version'] as const;

// One valid row per table, inserted as the owner (rt_migrate), which can insert anywhere
const INSERT_ROW: Record<(typeof existingImmutable)[number], string> = {
  prompt_version: `INSERT INTO prompt_version (task_name, version, schema_version, template, template_sha256)
    VALUES ('t', (SELECT coalesce(max(version), 0) + 1 FROM prompt_version), 1, 'x', 'y')`,
  model_config_revision: `INSERT INTO model_config_revision
    (model_config_id, model_id, structured_output_mode, supports_system_prompt, context_tokens,
     max_output_tokens, timeout_ms, max_concurrency, input_price_micros_per_mtok,
     output_price_micros_per_mtok, max_cost_per_call_micros, settings)
    SELECT id, 'm', 'prompted', true, 1000, 100, 1000, 1, 0, 0, 0, '{}' FROM model_config LIMIT 1`,
};

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  owner = new Pool({ connectionString: testDb.urls.rt_migrate });
  app = new Pool({ connectionString: testDb.urls.rt_app });
  await owner.query(
    `INSERT INTO model_provider (name, kind, locality) VALUES ('p', 'ollama', 'local')`,
  );
  await owner.query(
    `INSERT INTO model_config (provider_id, label) SELECT id, 'c' FROM model_provider LIMIT 1`,
  );
}, 180_000);

afterAll(async () => {
  await Promise.all([owner?.end(), app?.end()]);
  await testDb?.stop();
});

it('lists the full spec set of immutable tables', () => {
  expect([...IMMUTABLE_TABLES].sort()).toEqual(
    [
      'application_submission',
      'document_version',
      'fact_revision',
      'fact_revision_decision',
      'job_posting_revision',
      'model_config_revision',
      'prompt_version',
      'scoring_version',
      'stored_file',
      'template_version',
    ].sort(),
  );
});

describe.each(existingImmutable)('%s', (table) => {
  it('lets rt_app INSERT', async () => {
    await expect(app.query(INSERT_ROW[table])).resolves.toBeDefined();
  });

  it('refuses UPDATE and DELETE for rt_app by permission', async () => {
    await owner.query(INSERT_ROW[table]);
    await expect(app.query(`UPDATE ${table} SET created_at = now()`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(app.query(`DELETE FROM ${table}`)).rejects.toThrow(/permission denied/);
  });

  it('refuses UPDATE and DELETE for the owner rt_migrate by trigger', async () => {
    await owner.query(INSERT_ROW[table]);
    await expect(owner.query(`UPDATE ${table} SET created_at = now()`)).rejects.toThrow(
      new RegExp(`${table} is append-only`),
    );
    await expect(owner.query(`DELETE FROM ${table}`)).rejects.toThrow(
      new RegExp(`${table} is append-only`),
    );
  });

  it('refuses TRUNCATE for rt_app by permission and for the owner by trigger', async () => {
    await owner.query(INSERT_ROW[table]);
    await expect(app.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(/permission denied/);
    await expect(owner.query(`TRUNCATE ${table} CASCADE`)).rejects.toThrow(
      new RegExp(`${table} is append-only`),
    );
  });
});

it('refuses a TRUNCATE that reaches an immutable table through a foreign key', async () => {
  await owner.query(INSERT_ROW.model_config_revision);
  await expect(owner.query('TRUNCATE model_provider CASCADE')).rejects.toThrow(
    /model_config_revision is append-only/,
  );
});

it('gives a table that is added to the list later the trigger on the next apply', async () => {
  await owner.query('CREATE TABLE fact_revision (id int)');
  await owner.query('INSERT INTO fact_revision VALUES (1)');
  // before the next run the table is unprotected
  await expect(owner.query('UPDATE fact_revision SET id = 2')).resolves.toBeDefined();
  const client = await owner.connect();
  try {
    await applyRolesAndImmutability(client);
  } finally {
    client.release();
  }
  await expect(owner.query('UPDATE fact_revision SET id = 3')).rejects.toThrow(/append-only/);
  await expect(owner.query('DELETE FROM fact_revision')).rejects.toThrow(/append-only/);
  await expect(app.query('DELETE FROM fact_revision')).rejects.toThrow(/permission denied/);
});

describe('stored_file guard', () => {
  beforeAll(async () => {
    await owner.query(
      'CREATE TABLE stored_file (id int PRIMARY KEY, version_owned boolean NOT NULL)',
    );
    await owner.query('INSERT INTO stored_file VALUES (1, true), (2, false)');
    const client = await owner.connect();
    try {
      await applyRolesAndImmutability(client);
    } finally {
      client.release();
    }
  });

  it('blocks UPDATE and DELETE only on rows a version owns', async () => {
    await expect(owner.query('UPDATE stored_file SET id = 10 WHERE id = 1')).rejects.toThrow(
      /stored_file is append-only/,
    );
    await expect(owner.query('DELETE FROM stored_file WHERE id = 1')).rejects.toThrow(
      /stored_file is append-only/,
    );
    await expect(owner.query('UPDATE stored_file SET id = 20 WHERE id = 2')).resolves.toBeDefined();
    await expect(app.query('DELETE FROM stored_file WHERE id = 20')).resolves.toBeDefined();
  });

  it('blocks TRUNCATE, which would take the owned rows with it', async () => {
    await expect(owner.query('TRUNCATE stored_file')).rejects.toThrow(/stored_file is append-only/);
  });
});
