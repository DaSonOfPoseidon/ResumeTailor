import { fileURLToPath, pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { PgBoss } from 'pg-boss';
import { QUEUE_OPTIONS, QUEUES } from '../jobs/boss.js';
import { applyRolesAndImmutability } from './immutability.js';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle', import.meta.url));

const BAM_TIMEOUT_MS = 10 * 60_000;
const BAM_POLL_MS = 500;

// pg-boss runs the slow part of a schema upgrade (index builds, data moves) as async "bam" commands
// after start(). Stopping before they finish cancels them, so wait until none is pending or in
// progress. Throws, naming them, when any command failed or was rejected, or when they do not finish
// in time.
export async function waitForBam(
  boss: Pick<PgBoss, 'getBamStatus'>,
  { timeoutMs = BAM_TIMEOUT_MS, pollMs = BAM_POLL_MS } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const entries = await boss.getBamStatus();
    // a failed command holds every later one, and a rejected one is never run: no use waiting
    const broken = entries.filter((entry) => {
      const status: string = entry.status;
      return status === 'failed' || status === 'rejected';
    });
    if (broken.length > 0) {
      const which = broken.map((entry) => `${entry.status}: ${entry.count}`).join(', ');
      throw new Error(`pg-boss async migration commands did not succeed (${which})`);
    }
    const open = entries.filter(
      (entry) => entry.status === 'pending' || entry.status === 'in_progress',
    );
    if (open.length === 0) {
      return;
    }
    if (Date.now() >= deadline) {
      const left = open.map((entry) => `${entry.status}: ${entry.count}`).join(', ');
      throw new Error(
        `pg-boss async migration commands did not finish in ${timeoutMs} ms (${left})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

// Runs as rt_migrate: drizzle migrations, then the pg-boss schema and queues, then grants and triggers
// (last, so they cover the tables of the first two steps). Safe to run again.
export async function runMigrations(migrateUrl: string): Promise<void> {
  const pool = new Pool({ connectionString: migrateUrl, max: 1 });
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }

  // the only place pg-boss installs or upgrades its schema
  const boss = new PgBoss({ connectionString: migrateUrl, migrate: true });
  boss.on('error', (error) => console.error('pg-boss error:', error.message));
  try {
    await boss.start();
    // the dead letter queue must exist before the queue that names it
    await boss.createQueue(QUEUES.workflowFailed);
    await boss.createQueue(QUEUES.workflowAdvance, QUEUE_OPTIONS);
    // createQueue leaves an existing queue as it is, so option changes reach it here
    await boss.updateQueue(QUEUES.workflowAdvance, QUEUE_OPTIONS);
    await waitForBam(boss);
  } finally {
    await boss.stop({ graceful: false });
  }

  const client = new Client({ connectionString: migrateUrl });
  await client.connect();
  try {
    await applyRolesAndImmutability(client);
  } finally {
    await client.end();
  }
}

// `npm run db:migrate`: MIGRATE_DATABASE_URL is rt_migrate's URL, passed to this one-off command only
async function main(): Promise<void> {
  const url = process.env.MIGRATE_DATABASE_URL;
  if (!url) {
    throw new Error('MIGRATE_DATABASE_URL is required');
  }
  await runMigrations(url);
  console.log('Migrations applied');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
