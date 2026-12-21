import type { INestApplication } from '@nestjs/common';
import { createLocalJWKSet } from 'jose';
import request from 'supertest';
import { APP_ORIGIN, createTestApp, makeKey, mintToken, testEnv } from '../../test/support/app.js';

const HEADER = 'cf-access-jwt-assertion';

describe('CSRF and Origin checks', () => {
  let app: INestApplication;
  let srv: ReturnType<INestApplication['getHttpServer']>;
  let token: string;

  beforeAll(async () => {
    const key = await makeKey('kid-1');
    token = await mintToken(key);
    app = await createTestApp(testEnv(), createLocalJWKSet({ keys: [key.publicJwk] }));
    srv = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  // Reads the XSRF-TOKEN a GET hands out
  async function xsrfToken(): Promise<string> {
    const res = await request(srv).get('/api/health/live').expect(200);
    const cookie = [res.headers['set-cookie']].flat().find((c) => c?.startsWith('XSRF-TOKEN='));
    return cookie!.split(';')[0]!.slice('XSRF-TOKEN='.length);
  }

  it('GET without the cookie sets a 32-byte base64url XSRF-TOKEN, SameSite=Strict, Secure, not HttpOnly', async () => {
    const res = await request(srv).get('/api/health/live').expect(200);
    const cookie = [res.headers['set-cookie']].flat().find((c) => c?.startsWith('XSRF-TOKEN='))!;
    expect(cookie).toMatch(/^XSRF-TOKEN=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('HttpOnly');
  });

  it('GET with a valid cookie does not set a new one', async () => {
    const value = await xsrfToken();
    const res = await request(srv)
      .get('/api/health/live')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .expect(200);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('issues a different token each time', async () => {
    expect(await xsrfToken()).not.toBe(await xsrfToken());
  });

  it('POST without X-XSRF-TOKEN -> 403 csrf', async () => {
    const value = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .set('Origin', APP_ORIGIN)
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('POST without the cookie -> 403 csrf', async () => {
    const value = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('X-XSRF-TOKEN', value)
      .set('Origin', APP_ORIGIN)
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('POST with a mismatched header -> 403 csrf', async () => {
    const value = await xsrfToken();
    const other = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .set('X-XSRF-TOKEN', other)
      .set('Origin', APP_ORIGIN)
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('POST with a header of a different length -> 403 csrf (no throw from timingSafeEqual)', async () => {
    const value = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .set('X-XSRF-TOKEN', value.slice(0, 10))
      .set('Origin', APP_ORIGIN)
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('POST with a matching token but a foreign Origin -> 403 csrf', async () => {
    const value = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .set('X-XSRF-TOKEN', value)
      .set('Origin', 'https://evil.example.net')
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('POST with a matching token and no Origin -> 403 csrf', async () => {
    const value = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .set('X-XSRF-TOKEN', value)
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('POST with a matching token and Origin null -> 403 csrf', async () => {
    const value = await xsrfToken();
    await request(srv)
      .post('/api/probe')
      .set('Cookie', `XSRF-TOKEN=${value}`)
      .set('X-XSRF-TOKEN', value)
      .set('Origin', 'null')
      .set(HEADER, token)
      .expect(403, { error: 'csrf' });
  });

  it('rejects every state-changing method without the token', async () => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const agent = request(srv);
      await agent[method]('/api/probe')
        .set('Origin', APP_ORIGIN)
        .set(HEADER, token)
        .expect(403, { error: 'csrf' });
    }
  });

  it('POST with a matching token and APP_ORIGIN passes to the handler', async () => {
    const value = await xsrfToken();
    // 200 from the guarded test route means CSRF and the Access guard both let it through
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const agent = request(srv);
      const res = await agent[method]('/api/probe')
        .set('Cookie', `XSRF-TOKEN=${value}`)
        .set('X-XSRF-TOKEN', value)
        .set('Origin', APP_ORIGIN)
        .set(HEADER, token);
      expect(res.status).toBe(200);
    }
  });

  it('a trailing slash on APP_ORIGIN in .env does not break the Origin match', async () => {
    const key = await makeKey('kid-1');
    const slashed = await createTestApp(
      testEnv({ APP_ORIGIN: `${APP_ORIGIN}/` }),
      createLocalJWKSet({ keys: [key.publicJwk] }),
    );
    try {
      const res = await request(slashed.getHttpServer()).get('/api/health/live');
      const cookie = [res.headers['set-cookie']].flat()[0]!.split(';')[0]!;
      const value = cookie.slice('XSRF-TOKEN='.length);
      const post = await request(slashed.getHttpServer())
        .post('/api/probe')
        .set('Cookie', cookie)
        .set('X-XSRF-TOKEN', value)
        .set('Origin', APP_ORIGIN)
        .set(HEADER, await mintToken(key));
      expect(post.status).toBe(200);
    } finally {
      await slashed.close();
    }
  });
});
