import {
  Inject,
  Injectable,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import type { PgBoss } from 'pg-boss';
import { ENV, loadEnv, type Env } from '../config/env.js';
import { createDb, type Db } from '../db/client.js';
import { markOrphanedCalls } from '../llm/run-task.js';
import { createBoss } from './boss.js';
import { WorkflowService } from './workflow.service.js';

export const BOSS = Symbol('BOSS');
export const DB = Symbol('DB');
const PG = Symbol('PG');
// How long shutdown waits, after pg-boss stopped, for handlers that are still finishing
const DRAIN_TIMEOUT_MS = 25_000;
type Pg = ReturnType<typeof createDb>;

// Starts pg-boss and the workflow workers with the app, and stops them (and the pool) on shutdown
@Injectable()
export class JobsRuntime implements OnApplicationBootstrap, OnApplicationShutdown {
  // true from the end of bootstrap until shutdown begins; /api/health reports a stopped runtime
  started = false;

  constructor(
    @Inject(BOSS) private readonly boss: PgBoss,
    @Inject(PG) private readonly pg: Pg,
    private readonly workflows: WorkflowService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await markOrphanedCalls(this.pg.db);
    await this.boss.start();
    await this.workflows.start();
    this.started = true;
  }

  async onApplicationShutdown(): Promise<void> {
    this.started = false;
    await this.boss.stop({ graceful: true, timeout: 20_000 });
    // pg-boss gives up on a handler that outlasts its timeout; the handler still has writes to make
    await this.workflows.drain(DRAIN_TIMEOUT_MS);
    await this.pg.pool.end();
  }
}

@Module({
  providers: [
    { provide: ENV, useFactory: () => loadEnv(process.env) },
    {
      provide: BOSS,
      inject: [ENV],
      useFactory: (env: Env) => {
        const boss = createBoss(env.DATABASE_URL);
        boss.on('error', (error) => console.error('pg-boss error:', error.message));
        return boss;
      },
    },
    {
      provide: PG,
      inject: [ENV],
      useFactory: (env: Env) => createDb(env.DATABASE_URL),
    },
    { provide: DB, inject: [PG], useFactory: (pg: Pg) => pg.db },
    {
      provide: WorkflowService,
      inject: [BOSS, DB],
      useFactory: (boss: PgBoss, db: Db) => new WorkflowService(boss, db),
    },
    JobsRuntime,
  ],
  exports: [WorkflowService, DB, BOSS, JobsRuntime],
})
export class JobsModule {}
