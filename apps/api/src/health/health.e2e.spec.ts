import { type INestApplication, Logger } from '@nestjs/common';
import request from 'supertest';
import { createTestApp, testEnv } from '../../test/support/app.js';
import { JobsRuntime } from '../jobs/jobs.module.js';

describe('health', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp(testEnv());
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health/live returns 200 {status:"ok"}', async () => {
    await request(app.getHttpServer()).get('/api/health/live').expect(200, { status: 'ok' });
  });

  it('GET /api/unknown is a 404 from the API, not the SPA fallback', async () => {
    await request(app.getHttpServer()).get('/api/unknown').expect(404);
  });
});

describe('health without a database', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // the default test app has no reachable database and no started job runtime
    app = await createTestApp(testEnv());
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health is 503 {status:"degraded"} and leaks no error detail', async () => {
    await request(app.getHttpServer()).get('/api/health').expect(503, { status: 'degraded' });
  });

  it('GET /api/health/live is still 200: it never touches the database', async () => {
    await request(app.getHttpServer()).get('/api/health/live').expect(200, { status: 'ok' });
  });
});

describe('health with a failing database', () => {
  it('GET /api/health is 503 {status:"degraded"} and leaks no error detail', async () => {
    const url = new URL(testEnv().DATABASE_URL);
    url.host = '127.0.0.1:1';
    const app = await createTestApp(testEnv({ DATABASE_URL: url.href }), undefined, {
      configure: (builder) => builder.overrideProvider(JobsRuntime).useValue({ started: true }),
    });
    const logged = vi.spyOn(Logger.prototype, 'warn');
    try {
      const response = await request(app.getHttpServer()).get('/api/health').expect(503);
      expect(response.body).toEqual({ status: 'degraded' });
      expect(response.text).not.toContain('ECONNREFUSED');
      // the query really was made, and failed
      expect(logged).toHaveBeenCalledWith(expect.stringContaining('database query failed'));
    } finally {
      logged.mockRestore();
      await app.close();
    }
  });
});
