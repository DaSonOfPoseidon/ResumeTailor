import { pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { BackupRunDetails } from '@resumetailor/shared';
import { zjsonb } from '../zjsonb.js';

export const backupRunKindEnum = pgEnum('backup_run_kind', ['backup', 'verify', 'drill']);
export const backupRunStatusEnum = pgEnum('backup_run_status', ['succeeded', 'failed']);

export const backupRun = pgTable('backup_run', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: backupRunKindEnum('kind').notNull(),
  status: backupRunStatusEnum('status').notNull(),
  stage: text('stage'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }).notNull().defaultNow(),
  details: zjsonb('details', BackupRunDetails).notNull(),
});
