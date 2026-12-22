import { createHash } from 'node:crypto';
import type { GenerationSettings } from '@resumetailor/shared';
import { eq, sql } from 'drizzle-orm';
import stringify from 'safe-stable-stringify';
import type { Db } from '../db/client.js';
import { aiCallCache } from '../db/schema/llm.js';

export type CacheKeyParts = {
  task: string;
  promptVersion: number;
  schemaVersion: number;
  input: unknown;
  modelConfigRevisionId: string;
  settings: GenerationSettings;
};

// The sha256 of the parts in a stable serialization: the key order of the input does not matter
export function cacheKey(parts: CacheKeyParts): string {
  return createHash('sha256').update(stringify(parts)).digest('hex');
}

// The cached output as stored, or undefined on a miss. The caller validates it against its schema.
export async function getCached(db: Db, key: string): Promise<unknown> {
  const [row] = await db.select().from(aiCallCache).where(eq(aiCallCache.key, key));
  return row?.output;
}

// Stores an output; an existing entry under the same key is overwritten (the bypassCache case)
export async function putCached(
  db: Db,
  entry: { key: string; taskName: string; modelConfigRevisionId: string; output: unknown },
): Promise<void> {
  await db
    .insert(aiCallCache)
    .values(entry)
    .onConflictDoUpdate({
      target: aiCallCache.key,
      set: {
        taskName: entry.taskName,
        modelConfigRevisionId: entry.modelConfigRevisionId,
        output: entry.output,
        createdAt: sql`now()`,
      },
    });
}
