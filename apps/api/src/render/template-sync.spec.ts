import { createHash } from 'node:crypto';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb } from '../db/client.js';
import { templateVersion } from '../db/schema/templates.js';
import { syncTemplate, TEMPLATE, TemplateSync } from './template-sync.js';

let testDb: TestDb;
let connection: ReturnType<typeof createDb>;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  connection = createDb(testDb.urls.rt_app);
}, 180_000);

afterAll(async () => {
  await connection?.pool.end();
  await testDb?.stop();
});

const rows = () => connection.db.select().from(templateVersion).orderBy(templateVersion.number);

it('records the template that the app renders with, once', async () => {
  const sync = new TemplateSync(connection.db);
  await Promise.all([sync.onModuleInit(), sync.onModuleInit()]);
  await sync.onModuleInit();

  const [row, ...rest] = await rows();
  expect(rest).toEqual([]);
  expect(row).toMatchObject({ name: 'resume', number: 2, rendererVersion: 'typst 0.15.1' });
  expect(row!.source).toContain('us-letter');
  expect(row!.sha256).toBe(createHash('sha256').update(row!.source).digest('hex'));
});

it('refuses a changed file under the same number, and takes it under a new one', async () => {
  await expect(syncTemplate(connection.db, TEMPLATE, '// changed')).rejects.toThrow(
    /resume v2 changed without a new version number/,
  );

  await syncTemplate(connection.db, { ...TEMPLATE, number: 3 }, '// changed');

  expect((await rows()).map(({ number }) => number)).toEqual([2, 3]);
});

it('starts on a database that recorded the template without links, as version 1', async () => {
  await syncTemplate(connection.db, { ...TEMPLATE, number: 1 }, '// without links');

  await expect(new TemplateSync(connection.db).onModuleInit()).resolves.toBeUndefined();
});
