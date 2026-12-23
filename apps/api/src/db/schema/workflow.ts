import { integer, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { AwaitingUserReason, StepError } from '@resumetailor/shared';
import { z } from 'zod';
import { zjsonb } from '../zjsonb.js';

export const workflowRunStatusEnum = pgEnum('workflow_run_status', [
  'queued',
  'running',
  'awaiting_user',
  'succeeded',
  'failed',
  'cancelled',
]);
export const jobStepStatusEnum = pgEnum('job_step_status', [
  'pending',
  'running',
  'done',
  'failed',
  'awaiting_user',
  'cancelled',
]);

export const workflowRun = pgTable('workflow_run', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: text('kind').notNull(),
  subjectId: uuid('subject_id'),
  status: workflowRunStatusEnum('status').notNull(),
  awaiting: zjsonb('awaiting', AwaitingUserReason),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const jobStep = pgTable(
  'job_step',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workflowRunId: uuid('workflow_run_id')
      .notNull()
      .references(() => workflowRun.id),
    idx: integer('idx').notNull(),
    name: text('name').notNull(),
    status: jobStepStatusEnum('status').notNull(),
    inputHash: text('input_hash'),
    output: zjsonb('output', z.unknown()),
    bossJobId: text('boss_job_id'),
    // counts the claims. Only the worker that made the last one may save, park or fail the step.
    attempt: integer('attempt').notNull().default(0),
    // the external model revisions the user approved for this step, one click each
    approvedExternalRevisionIds: uuid('approved_external_revision_ids')
      .array()
      .notNull()
      .default([]),
    error: zjsonb('error', StepError),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (table) => [unique('job_step_run_idx_key').on(table.workflowRunId, table.idx)],
);
