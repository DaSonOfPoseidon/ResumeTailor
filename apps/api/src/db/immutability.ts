import type { ClientBase } from 'pg';

// RULE: a later migration that deliberately rewrites rows in an immutable table must run
//   ALTER TABLE <table> DISABLE TRIGGER rt_immutable;
// before the rewrite and
//   ALTER TABLE <table> ENABLE TRIGGER rt_immutable;
// after it, both inside the same migration file. The trigger stops UPDATE and DELETE even for the
// table owner (rt_migrate); rt_app is also denied the privileges. TRUNCATE fires no row triggers, so a
// second trigger, rt_immutable_truncate, refuses it.

// Tables that are append-only (spec §12). Tables that do not exist yet (later phases) are skipped
// and picked up by the next run, once they exist.
export const IMMUTABLE_TABLES = [
  'fact_revision',
  'fact_revision_decision',
  'document_version',
  'application_submission',
  'job_posting_revision',
  'model_config_revision',
  'template_version',
  'scoring_version',
  'prompt_version',
  'stored_file',
] as const;

// Tables whose row trigger raises only for rows a version owns (stored_file.version_owned, added in
// Phase 2). rt_app keeps UPDATE and DELETE on them, because other rows stay mutable. TRUNCATE is
// always refused, because it can't spare the owned rows.
const GUARDED_TABLES: readonly string[] = ['stored_file'];

const PGBOSS_SCHEMA = 'pgboss';
// drizzle's own migration journal: no one but rt_migrate writes it, rt_backup only dumps it
const DRIZZLE_SCHEMA = 'drizzle';

const quote = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;

// relkind r (table) and p (partitioned table). pg-boss keeps its jobs in partitions, which are
// separate relations that need their own grants.
async function existingTables(client: ClientBase, schema: string): Promise<string[]> {
  const { rows } = await client.query<{ relname: string }>(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
    [schema],
  );
  return rows.map((row) => row.relname);
}

// Idempotent. Run as rt_migrate (the owner of every object), outside any transaction: it opens its own.
export async function applyRolesAndImmutability(client: ClientBase): Promise<void> {
  const publicTables = await existingTables(client, 'public');
  const pgbossRelations = await existingTables(client, PGBOSS_SCHEMA);

  await client.query('BEGIN');
  try {
    // rt_app: DML on everything in public, then the append-only tables lose UPDATE and DELETE
    await client.query('GRANT USAGE ON SCHEMA public TO rt_app, rt_backup');
    await client.query(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rt_app',
    );
    await client.query('GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO rt_app');
    for (const table of IMMUTABLE_TABLES) {
      if (publicTables.includes(table) && !GUARDED_TABLES.includes(table)) {
        await client.query(`REVOKE UPDATE, DELETE ON ${quote(table)} FROM rt_app`);
      }
    }
    // backup_run is written by the backup scripts (rt_backup); the app only reads it for /api/health
    if (publicTables.includes('backup_run')) {
      await client.query('REVOKE ALL ON backup_run FROM rt_app');
      await client.query('GRANT SELECT ON backup_run TO rt_app');
      await client.query('GRANT INSERT ON backup_run TO rt_backup');
    }

    // rt_backup reads everything it dumps
    await client.query('GRANT SELECT ON ALL TABLES IN SCHEMA public TO rt_backup');
    await client.query('GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO rt_backup');

    // pg_dump reads the drizzle schema too (its migration journal)
    await client.query(`GRANT USAGE ON SCHEMA ${quote(DRIZZLE_SCHEMA)} TO rt_backup`);
    await client.query(
      `GRANT SELECT ON ALL TABLES IN SCHEMA ${quote(DRIZZLE_SCHEMA)} TO rt_backup`,
    );
    await client.query(
      `GRANT SELECT ON ALL SEQUENCES IN SCHEMA ${quote(DRIZZLE_SCHEMA)} TO rt_backup`,
    );

    // pg-boss runtime grants (pg-boss docs, "Runtime roles"): no INSERT or UPDATE on bam, because a
    // migrating instance runs the commands stored there with its own privileges; UPDATE on four
    // timestamp columns of version only.
    const schema = quote(PGBOSS_SCHEMA);
    await client.query(`GRANT USAGE ON SCHEMA ${schema} TO rt_app, rt_backup`);
    for (const table of pgbossRelations) {
      const name = `${schema}.${quote(table)}`;
      if (table === 'bam') {
        await client.query(`GRANT SELECT ON ${name} TO rt_app`);
      } else if (table === 'version') {
        await client.query(`GRANT SELECT ON ${name} TO rt_app`);
        await client.query(
          `GRANT UPDATE (cron_on, flow_on, reindex_on, monitor_backoff_on) ON ${name} TO rt_app`,
        );
      } else {
        await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${name} TO rt_app`);
      }
    }
    await client.query(`GRANT USAGE ON ALL SEQUENCES IN SCHEMA ${schema} TO rt_app`);
    await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA ${schema} TO rt_backup`);
    await client.query(`GRANT SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO rt_backup`);

    // the trigger functions
    await client.query(`
      CREATE OR REPLACE FUNCTION rt_forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
      END $$`);
    await client.query(`
      CREATE OR REPLACE FUNCTION rt_forbid_owned_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.version_owned THEN
          RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
        END IF;
        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;
        RETURN NEW;
      END $$`);

    for (const table of IMMUTABLE_TABLES) {
      if (!publicTables.includes(table)) {
        continue;
      }
      const fn = GUARDED_TABLES.includes(table) ? 'rt_forbid_owned_mutation' : 'rt_forbid_mutation';
      await client.query(`DROP TRIGGER IF EXISTS rt_immutable ON ${quote(table)}`);
      await client.query(
        `CREATE TRIGGER rt_immutable BEFORE UPDATE OR DELETE ON ${quote(table)}
         FOR EACH ROW EXECUTE FUNCTION ${fn}()`,
      );
      await client.query(`DROP TRIGGER IF EXISTS rt_immutable_truncate ON ${quote(table)}`);
      await client.query(
        `CREATE TRIGGER rt_immutable_truncate BEFORE TRUNCATE ON ${quote(table)}
         FOR EACH STATEMENT EXECUTE FUNCTION rt_forbid_mutation()`,
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
