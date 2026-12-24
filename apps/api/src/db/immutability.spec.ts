import { Pool } from 'pg';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { applyRolesAndImmutability, IMMUTABLE_TABLES } from './immutability.js';

let testDb: TestDb;
let owner: Pool;
let app: Pool;

// The fully immutable tables that exist so far
const existingImmutable = [
  'model_config_revision',
  'prompt_version',
  'fact_revision',
  'fact_revision_decision',
  'job_posting_revision',
  'scoring_version',
  'template_version',
] as const;
const NEW_REVISION = `INSERT INTO fact_revision (fact_id, number, payload, source)
    SELECT id, (SELECT coalesce(max(number), 0) + 1 FROM fact_revision), '{}', '{}' FROM fact LIMIT 1`;

// One valid row per table, inserted as the owner (rt_migrate), which can insert anywhere
const INSERT_ROW: Record<(typeof existingImmutable)[number], string> = {
  prompt_version: `INSERT INTO prompt_version (task_name, version, schema_version, template, template_sha256)
    VALUES ('t', (SELECT coalesce(max(version), 0) + 1 FROM prompt_version), 1, 'x', 'y')`,
  model_config_revision: `INSERT INTO model_config_revision
    (model_config_id, model_id, structured_output_mode, supports_system_prompt, context_tokens,
     max_output_tokens, timeout_ms, max_concurrency, input_price_micros_per_mtok,
     output_price_micros_per_mtok, max_cost_per_call_micros, settings)
    SELECT id, 'm', 'prompted', true, 1000, 100, 1000, 1, 0, 0, 0, '{}' FROM model_config LIMIT 1`,
  fact_revision: NEW_REVISION,
  fact_revision_decision: `WITH revision AS (${NEW_REVISION} RETURNING id)
    INSERT INTO fact_revision_decision (revision_id, decision) SELECT id, 'approved' FROM revision`,
  job_posting_revision: `INSERT INTO job_posting_revision (job_posting_id, number, raw, text, flags)
    SELECT id, (SELECT coalesce(max(number), 0) + 1 FROM job_posting_revision), 'x', 'x', '[]'
    FROM job_posting LIMIT 1`,
  scoring_version: `INSERT INTO scoring_version (number, weights)
    VALUES ((SELECT coalesce(max(number), 0) + 1 FROM scoring_version), '{}')`,
  template_version: `INSERT INTO template_version (name, number, source, sha256, renderer_version)
    VALUES ('t', (SELECT coalesce(max(number), 0) + 1 FROM template_version), 'x', 'y', 'z')`,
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
  await owner.query(`INSERT INTO fact (kind) VALUES ('skill_claim')`);
  await owner.query('INSERT INTO job_posting DEFAULT VALUES');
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
    await expect(app.query(`UPDATE ${table} SET id = id`)).rejects.toThrow(/permission denied/);
    await expect(app.query(`DELETE FROM ${table}`)).rejects.toThrow(/permission denied/);
  });

  it('refuses UPDATE and DELETE for the owner rt_migrate by trigger', async () => {
    await owner.query(INSERT_ROW[table]);
    await expect(owner.query(`UPDATE ${table} SET id = id`)).rejects.toThrow(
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
  await owner.query('CREATE TABLE document_version (id int)');
  await owner.query('INSERT INTO document_version VALUES (1)');
  // before the next run the table is unprotected
  await expect(owner.query('UPDATE document_version SET id = 2')).resolves.toBeDefined();
  const client = await owner.connect();
  try {
    await applyRolesAndImmutability(client);
  } finally {
    client.release();
  }
  await expect(owner.query('UPDATE document_version SET id = 3')).rejects.toThrow(/append-only/);
  await expect(owner.query('DELETE FROM document_version')).rejects.toThrow(/append-only/);
  await expect(app.query('DELETE FROM document_version')).rejects.toThrow(/permission denied/);
});

describe('stored_file guard', () => {
  beforeAll(async () => {
    await owner.query(
      `INSERT INTO stored_file (kind, mime, bytes, sha256, size, version_owned) VALUES
       ('version_pdf', 'a', 'x', 'owned', 1, true), ('import_source', 'a', 'x', 'free', 1, false)`,
    );
  });

  it('blocks UPDATE and DELETE only on rows a version owns', async () => {
    await expect(
      owner.query("UPDATE stored_file SET mime = 'b' WHERE version_owned"),
    ).rejects.toThrow(/stored_file is append-only/);
    await expect(owner.query('DELETE FROM stored_file WHERE version_owned')).rejects.toThrow(
      /stored_file is append-only/,
    );
    await expect(
      owner.query("UPDATE stored_file SET mime = 'b' WHERE NOT version_owned"),
    ).resolves.toBeDefined();
    await expect(
      app.query('DELETE FROM stored_file WHERE NOT version_owned'),
    ).resolves.toBeDefined();
  });

  it('blocks TRUNCATE, which would take the owned rows with it', async () => {
    await expect(owner.query('TRUNCATE stored_file')).rejects.toThrow(/stored_file is append-only/);
  });
});
