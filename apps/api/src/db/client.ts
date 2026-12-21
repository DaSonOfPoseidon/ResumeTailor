import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as backup from './schema/backup.js';
import * as llm from './schema/llm.js';
import * as models from './schema/models.js';
import * as workflow from './schema/workflow.js';

export const schema = { ...models, ...llm, ...workflow, ...backup };
export type Db = NodePgDatabase<typeof schema>;

export function createDb(
  url: string,
  options: Omit<PoolConfig, 'connectionString'> = {},
): { db: Db; pool: Pool } {
  const pool = new Pool({ ...options, connectionString: url });
  // an idle connection dropped by the server must not crash the process
  pool.on('error', (error) => console.error('Postgres pool error:', error.message));
  return { db: drizzle({ client: pool, schema }), pool };
}
