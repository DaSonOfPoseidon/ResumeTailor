import { pathToFileURL } from 'node:url';
import { count, getTableName, is, sql } from 'drizzle-orm';
import { getTableConfig, PgTable, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { BackupManifest } from '@resumetailor/shared';
import { ZodError } from 'zod';
import { createDb, schema, type Tx } from './client.js';

const BATCH_SIZE = 500;

export type ValidationReport = {
  ok: boolean;
  tableErrors: { table: string; rowId?: string; error: string }[];
  countMismatches: { table: string; expected: number; actual: number }[];
  hashMismatches: string[];
};

const tables = Object.values<unknown>(schema).filter((value): value is PgTable =>
  is(value, PgTable),
);

// Reads every row of every table in the Drizzle schema, so each zjsonb column parses its value, and
// compares the result with the backup manifest when one is given. It only reads: a single READ ONLY
// transaction on one snapshot, so it works under rt_verify and the counts agree with the data it read.
export async function validateDatabase(
  url: string,
  manifest?: BackupManifest,
): Promise<ValidationReport> {
  const { db, pool } = createDb(url);
  const report: ValidationReport = {
    ok: true,
    tableErrors: [],
    countMismatches: [],
    hashMismatches: [],
  };
  try {
    await db.transaction(
      async (tx) => {
        for (const table of tables) {
          const name = getTableName(table);
          const { columns } = getTableConfig(table);
          const primaryKey = columns.filter((column) => column.primary);
          const readColumns = columns.filter((column) => column.getSQLType() !== 'bytea');
          const orderBy = primaryKey.length > 0 ? primaryKey : [sql`ctid`];
          const page = (limit: number, offset: number) =>
            tx
              // a batch of whole files would not fit in memory, and storedFileMismatches checks the bytes
              .select(Object.fromEntries(readColumns.map((column) => [column.name, column])))
              .from(table)
              .orderBy(...orderBy)
              .limit(limit)
              .offset(offset);

          const [{ total }] = await tx.select({ total: count() }).from(table);

          for (let offset = 0; offset < total; offset += BATCH_SIZE) {
            try {
              await page(BATCH_SIZE, offset);
            } catch (error) {
              if (!(error instanceof ZodError)) {
                throw error;
              }
              // a bad row fails the whole batch: read it again one row at a time to find which
              for (let row = offset; row < Math.min(offset + BATCH_SIZE, total); row++) {
                try {
                  await page(1, row);
                } catch (rowError) {
                  if (!(rowError instanceof ZodError)) {
                    throw rowError;
                  }
                  report.tableErrors.push({
                    table: name,
                    rowId: await rowId(tx, table, primaryKey, orderBy, row),
                    error: rowError.message,
                  });
                }
              }
            }
          }
        }

        if (manifest) {
          report.hashMismatches = await storedFileMismatches(tx, manifest);
          const actualCounts = await tableCounts(tx);
          for (const table of new Set([
            ...Object.keys(actualCounts),
            ...Object.keys(manifest.counts),
          ])) {
            const expected = manifest.counts[table] ?? 0;
            const actual = actualCounts[table] ?? 0;
            if (expected !== actual) {
              report.countMismatches.push({ table, expected, actual });
            }
          }
        }
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  } finally {
    await pool.end();
  }

  report.ok =
    report.tableErrors.length === 0 &&
    report.countMismatches.length === 0 &&
    report.hashMismatches.length === 0;
  return report;
}

// The primary key of the row at `offset`, read without its jsonb columns so it cannot fail the same way
async function rowId(
  tx: Tx,
  table: PgTable,
  primaryKey: AnyPgColumn[],
  orderBy: (AnyPgColumn | ReturnType<typeof sql>)[],
  offset: number,
): Promise<string | undefined> {
  if (primaryKey.length === 0) {
    return undefined;
  }
  const selection = Object.fromEntries(primaryKey.map((column) => [column.name, column]));
  const [row] = await tx
    .select(selection)
    .from(table)
    .orderBy(...orderBy)
    .limit(1)
    .offset(offset);
  return primaryKey
    .map((column) => String((row as Record<string, unknown>)[column.name]))
    .join(':');
}

// Rows per table, keyed `schema.table`, for every base table in public and pgboss. The same query
// backup.sh runs for the manifest (master plan, Task 12 step 2), so the two sets of keys agree.
async function tableCounts(tx: Tx): Promise<Record<string, number>> {
  const { rows } = await tx.execute<{ counts: Record<string, number> | null }>(sql`
    SELECT json_object_agg(table_schema||'.'||table_name,
      (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text::bigint) AS counts
    FROM information_schema.tables WHERE table_schema IN ('public','pgboss') AND table_type='BASE TABLE'`);
  return rows[0]?.counts ?? {};
}

// Returns the ids of the files whose bytes don't have the sha256 in the manifest, or that only one side has.
// Postgres computes the hashes, so no file is loaded here. A backup from before the table existed has none.
async function storedFileMismatches(tx: Tx, manifest: BackupManifest): Promise<string[]> {
  const exists = await tx.execute<{ present: boolean }>(
    sql`SELECT to_regclass('public.stored_file') IS NOT NULL AS present`,
  );
  if (!exists.rows[0]?.present) {
    return [];
  }
  const { rows } = await tx.execute<{ id: string; sha256: string }>(
    sql`SELECT id::text AS id, encode(sha256(bytes), 'hex') AS sha256 FROM stored_file`,
  );
  const actual = new Map(rows.map((row) => [row.id, row.sha256]));
  const ids = new Set([...actual.keys(), ...Object.keys(manifest.storedFiles)]);
  return [...ids].filter((id) => actual.get(id) !== manifest.storedFiles[id]);
}

// `npm run db:validate -- [--manifest-stdin]`: DATABASE_URL names the database to check (rt_verify's
// URL on the scratch database during the restore check). Prints the report as JSON, exits 1 unless ok.
async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL is required');
  }
  let manifest: BackupManifest | undefined;
  if (process.argv.includes('--manifest-stdin')) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk as Buffer);
    }
    manifest = BackupManifest.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  }
  const report = await validateDatabase(url, manifest);
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
