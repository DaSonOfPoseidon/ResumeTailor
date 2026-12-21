import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import { ENV } from '../config/env.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { LlmModule, LlmService } from './llm.module.js';

let testDb: TestDb;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
}, 240_000);

afterAll(async () => {
  await testDb?.stop();
});

describe('LlmModule', () => {
  it('records the task prompts at startup and provides the LlmService', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [LlmModule] })
      .overrideProvider(ENV)
      .useValue({ DATABASE_URL: testDb.urls.rt_app })
      .compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const admin = new Pool({ connectionString: testDb.urls.superuser });
    try {
      expect(app.get(LlmService)).toBeInstanceOf(LlmService);
      const { rows } = await admin.query('SELECT task_name, version FROM prompt_version');
      expect(rows).toContainEqual({ task_name: 'connection_test', version: 1 });
    } finally {
      await admin.end();
      await app.close();
    }
  });

  it('a prompt changed without a new version stops the start before any worker runs', async () => {
    const admin = new Pool({ connectionString: testDb.urls.superuser });
    await admin.query(`ALTER TABLE prompt_version DISABLE TRIGGER USER;
      UPDATE prompt_version SET template_sha256 = 'another prompt';
      ALTER TABLE prompt_version ENABLE TRIGGER USER`);
    await admin.end();
    const moduleRef = await Test.createTestingModule({ imports: [LlmModule] })
      .overrideProvider(ENV)
      .useValue({ DATABASE_URL: testDb.urls.rt_app })
      .compile();
    const app = moduleRef.createNestApplication();
    const start = vi.spyOn(app.get(WorkflowService), 'start');
    try {
      await expect(app.init()).rejects.toThrow(/connection_test/);
      expect(start).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
