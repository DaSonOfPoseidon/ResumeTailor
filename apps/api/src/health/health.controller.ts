import { Controller, Get, Inject, Logger, ServiceUnavailableException } from '@nestjs/common';
import { desc, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { backupRun } from '../db/schema/backup.js';
import { DB, JobsRuntime } from '../jobs/jobs.module.js';
import { Public } from '../security/public.decorator.js';

const HOUR_MS = 3_600_000;
// the nightly backup must have succeeded within 36 hours, the weekly restore check within 8 days
const BACKUP_MAX_AGE_MS = 36 * HOUR_MS;
const VERIFY_MAX_AGE_MS = 8 * 24 * HOUR_MS;

// a database that doesn't answer by then counts as down, before the monitor gives up waiting itself
const QUERY_TIMEOUT_MS = 3_000;

type Status = { status: 'ok' };

// Health endpoints need no Access token: they return no data beyond the status
@Public()
@Controller('health')
export class HealthController {
  private readonly logger = new Logger(HealthController.name);
  // the check that is running, shared by all requests: a stuck database must not use up the pool's connections
  private pending: Promise<string | null> | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly runtime: JobsRuntime,
  ) {}

  // The Docker healthcheck: the process is up. It never touches the database.
  @Get('live')
  live(): Status {
    return { status: 'ok' };
  }

  // The monitoring path. The reason for a 503 goes to the log, never into the response.
  @Get()
  async health(): Promise<Status> {
    const problem = await this.problem();
    if (problem) {
      this.logger.warn(`health degraded: ${problem}`);
      throw new ServiceUnavailableException({ status: 'degraded' });
    }
    return { status: 'ok' };
  }

  private async problem(): Promise<string | null> {
    if (this.runtime.started !== true) {
      return 'job runtime (pg-boss) is not started';
    }
    this.pending ??= this.backupProblem(new Date()).finally(() => {
      this.pending = undefined;
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(
        () => resolve(`the database gave no answer in ${QUERY_TIMEOUT_MS} ms`),
        QUERY_TIMEOUT_MS,
      );
    });
    try {
      return await Promise.race([this.pending, timeout]);
    } catch (error) {
      return `database query failed: ${error instanceof Error ? error.message : 'unknown error'}`;
    } finally {
      clearTimeout(timer);
    }
  }

  private async backupProblem(now: Date): Promise<string | null> {
    // the most recent row of each (kind, status), for the two kinds that gate the health
    const rows = await this.db
      .selectDistinctOn([backupRun.kind, backupRun.status], {
        kind: backupRun.kind,
        status: backupRun.status,
        finishedAt: backupRun.finishedAt,
      })
      .from(backupRun)
      .where(inArray(backupRun.kind, ['backup', 'verify']))
      .orderBy(backupRun.kind, backupRun.status, desc(backupRun.finishedAt));
    const latest = (kind: string, status: string): Date | undefined =>
      rows.find((row) => row.kind === kind && row.status === status)?.finishedAt;

    const backupOk = latest('backup', 'succeeded');
    if (!backupOk || now.getTime() - backupOk.getTime() > BACKUP_MAX_AGE_MS) {
      return 'no successful backup in the last 36 hours';
    }
    const verifyOk = latest('verify', 'succeeded');
    if (!verifyOk || now.getTime() - verifyOk.getTime() > VERIFY_MAX_AGE_MS) {
      return 'no successful restore check in the last 8 days';
    }
    // a failure at or after the last success means the latest restore check failed
    const verifyFailed = latest('verify', 'failed');
    if (verifyFailed && verifyFailed.getTime() >= verifyOk.getTime()) {
      return 'the latest restore check failed';
    }
    return null;
  }
}
