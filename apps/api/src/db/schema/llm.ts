import { sql } from 'drizzle-orm';
import { bigint, integer, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { AiCallError } from '@resumetailor/shared';
import { z } from 'zod';
import { zjsonb } from '../zjsonb.js';
import { modelConfigRevision } from './models.js';

export const aiCallOutcomeEnum = pgEnum('ai_call_outcome', [
  'started',
  'succeeded',
  'malformed',
  'failed',
  'possibly_billed',
  'cached',
]);

export const aiCall = pgTable('ai_call', {
  id: uuid('id').primaryKey().defaultRandom(),
  // the job_step this call ran for; no foreign key, calls outlive their steps in the audit trail
  jobStepId: uuid('job_step_id'),
  taskName: text('task_name').notNull(),
  modelConfigRevisionId: uuid('model_config_revision_id')
    .notNull()
    .references(() => modelConfigRevision.id),
  budgetId: uuid('budget_id'),
  attempt: integer('attempt').notNull(),
  outcome: aiCallOutcomeEnum('outcome').notNull(),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  reservedMicros: bigint('reserved_micros', { mode: 'bigint' })
    .notNull()
    .default(sql`0`),
  costMicros: bigint('cost_micros', { mode: 'bigint' }),
  latencyMs: integer('latency_ms'),
  error: zjsonb('error', AiCallError),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});

export const aiCallCache = pgTable('ai_call_cache', {
  key: text('key').primaryKey(),
  taskName: text('task_name').notNull(),
  modelConfigRevisionId: uuid('model_config_revision_id').notNull(),
  output: zjsonb('output', z.unknown()).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
