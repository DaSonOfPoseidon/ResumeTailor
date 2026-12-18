import { eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { modelConfig, modelConfigRevision, modelProvider, taskModel } from '../db/schema/models.js';
import { PermanentTaskError } from './errors.js';
import type { ModelConfigRevisionRow, ModelProviderRow } from './providers.js';

export type ModelConfigRow = typeof modelConfig.$inferSelect;

// One model a task may run on: its config, the config's current revision and its provider
export type ChainEntry = {
  config: ModelConfigRow;
  revision: ModelConfigRevisionRow;
  provider: ModelProviderRow;
};

// The models a task may use, in order: the primary, then each fallback as configured. A retired or
// unknown fallback is skipped. A missing or retired primary is an error and is never replaced by a
// fallback, since that could be a silent switch from a local model to an external one.
export async function resolveChain(db: Db, taskName: string): Promise<ChainEntry[]> {
  const [task] = await db.select().from(taskModel).where(eq(taskModel.taskName, taskName));
  if (task === undefined) {
    throw new PermanentTaskError(`No model is configured for the task "${taskName}"`);
  }
  const ids = [...new Set([task.modelConfigId, ...task.fallbackModelConfigIds])];
  const rows = await db
    .select({ config: modelConfig, revision: modelConfigRevision, provider: modelProvider })
    .from(modelConfig)
    .innerJoin(modelProvider, eq(modelProvider.id, modelConfig.providerId))
    .innerJoin(modelConfigRevision, eq(modelConfigRevision.id, modelConfig.currentRevisionId))
    .where(inArray(modelConfig.id, ids));
  const byId = new Map(rows.map((row) => [row.config.id, row]));

  const primary = byId.get(task.modelConfigId);
  if (primary === undefined) {
    throw new PermanentTaskError(`No model is configured for the task "${taskName}"`);
  }
  if (primary.config.status !== 'active') {
    throw new PermanentTaskError(`The model configured for the task "${taskName}" is retired`);
  }
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row !== undefined && row.config.status === 'active' ? [row] : [];
  });
}

// Exactly one model config, ignoring any task assignment: for Settings' "Test connection". A retired
// config can still be tested.
export async function resolveSingle(db: Db, modelConfigId: string): Promise<ChainEntry[]> {
  const [row] = await db
    .select({ config: modelConfig, revision: modelConfigRevision, provider: modelProvider })
    .from(modelConfig)
    .innerJoin(modelProvider, eq(modelProvider.id, modelConfig.providerId))
    .innerJoin(modelConfigRevision, eq(modelConfigRevision.id, modelConfig.currentRevisionId))
    .where(eq(modelConfig.id, modelConfigId));
  if (row === undefined) {
    throw new PermanentTaskError(`The model config ${modelConfigId} does not exist`);
  }
  return [row];
}
