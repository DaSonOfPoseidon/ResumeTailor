import { PgBoss, type ConstructorOptions, type Queue } from 'pg-boss';

export const QUEUES = {
  workflowAdvance: 'workflow.advance',
  // dead letter queue of workflowAdvance: a job lands here once its retries are used up
  workflowFailed: 'workflow.failed',
} as const;

export const QUEUE_OPTIONS = {
  retryLimit: 3,
  retryBackoff: true,
  // pg-boss treats 0 as 1s under backoff; 5s spaces retries ~5-10s, 10-20s, 20-40s (rides out 429s).
  retryDelay: 5,
  retryDelayMax: 300,
  // Longer than the slowest chain of model calls that Settings allows (12 hours), because an expired job is
  // run and paid for again. A worker that died is noticed by its heartbeat, not by this.
  expireInSeconds: 24 * 3600,
  heartbeatSeconds: 60,
  deadLetter: QUEUES.workflowFailed,
} satisfies Omit<Queue, 'name'>;

// The runtime instance never installs or migrates the pg-boss schema (rt_app cannot change it):
// `db:migrate` does that as rt_migrate. With migrate:false, start() throws when the schema is missing.
// `options` is for tests (supervision intervals).
export function createBoss(appUrl: string, options: ConstructorOptions = {}): PgBoss {
  return new PgBoss({ ...options, connectionString: appUrl, migrate: false });
}
