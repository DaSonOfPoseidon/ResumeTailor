import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createLocalJWKSet, SignJWT } from 'jose';
import request from 'supertest';
import {
  createTestApp,
  makeKey,
  mintToken,
  testEnv,
  TEAM_DOMAIN,
  type TestKey,
} from '../../test/support/app.js';
import { AccessGuard, accessCertsUrl, createAccessJwks } from './access.guard.js';

const HEADER = 'cf-access-jwt-assertion';
const PROTECTED = '/api/probe';

describe('AccessGuard', () => {
  let key: TestKey;
  let app: INestApplication;
  let srv: ReturnType<INestApplication['getHttpServer']>;

  beforeAll(async () => {
    key = await makeKey('kid-1');
    app = await createTestApp(testEnv(), createLocalJWKSet({ keys: [key.publicJwk] }));
    srv = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
  });

  // /api/probe is a guarded test route: 200 means the guard let the request through
  it('403 without a token', async () => {
    await request(srv).get(PROTECTED).expect(403, { error: 'forbidden' });
  });

  it('403 with a garbage token', async () => {
    await request(srv).get(PROTECTED).set(HEADER, 'not-a-jwt').expect(403, { error: 'forbidden' });
  });

  it('403 with the wrong aud', async () => {
    const token = await mintToken(key, { aud: 'some-other-app' });
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('403 with the wrong iss', async () => {
    const token = await mintToken(key, { iss: 'https://evil.cloudflareaccess.com' });
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('403 when expired', async () => {
    const token = await mintToken(key, { expiresIn: Math.floor(Date.now() / 1000) - 120 });
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('403 when the email is not allowlisted', async () => {
    const token = await mintToken(key, { email: 'intruder@example.org' });
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('403 when the email claim is missing or not a string', async () => {
    for (const email of [undefined, 42, ['owner@example.org'], '']) {
      const token = await mintToken(key, { email });
      await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
    }
  });

  it('403 when signed by a key the JWKS does not hold', async () => {
    const stranger = await makeKey('kid-1');
    const token = await mintToken(stranger);
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('403 for a token with alg none', async () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${encode({ alg: 'none', kid: 'kid-1' })}.${encode({
      iss: `https://${TEAM_DOMAIN}`,
      aud: 'test-aud-tag',
      email: 'owner@example.org',
      exp: Math.floor(Date.now() / 1000) + 300,
    })}.`;
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('403 for an HS256 token, even one keyed with public material', async () => {
    const token = await new SignJWT({ email: 'owner@example.org' })
      .setProtectedHeader({ alg: 'HS256', kid: 'kid-1' })
      .setIssuer(`https://${TEAM_DOMAIN}`)
      .setAudience('test-aud-tag')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('0123456789abcdef0123456789abcdef'));
    await request(srv).get(PROTECTED).set(HEADER, token).expect(403, { error: 'forbidden' });
  });

  it('passes a valid token for an allowed email, case-insensitively', async () => {
    // ALLOWED_EMAILS is "Owner@Example.org"; the token carries other casings
    for (const email of ['owner@example.org', 'OWNER@EXAMPLE.ORG']) {
      const token = await mintToken(key, { email });
      const res = await request(srv).get(PROTECTED).set(HEADER, token);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ user: { email: 'owner@example.org' } });
    }
  });

  it('health endpoints need no token', async () => {
    await request(srv).get('/api/health/live').expect(200);
  });

  it('does not let the dev bypass work outside development', async () => {
    // supertest connects from loopback, so only the NODE_ENV and DEV_ACCESS_EMAIL gates stop it
    const other = await createTestApp(
      testEnv({ DEV_ACCESS_EMAIL: 'owner@example.org' }),
      createLocalJWKSet({ keys: [key.publicJwk] }),
    );
    try {
      await request(other.getHttpServer()).get(PROTECTED).expect(403, { error: 'forbidden' });
    } finally {
      await other.close();
    }
  });
});

describe('AccessGuard dev loopback bypass', () => {
  let key: TestKey;

  beforeAll(async () => {
    key = await makeKey('kid-1');
  });

  const devEnv = (overrides: Record<string, string | undefined> = {}) =>
    testEnv({ NODE_ENV: 'development', DEV_ACCESS_EMAIL: 'dev@example.org', ...overrides });

  it('lets loopback in as DEV_ACCESS_EMAIL in development', async () => {
    const app = await createTestApp(devEnv(), createLocalJWKSet({ keys: [key.publicJwk] }));
    try {
      const res = await request(app.getHttpServer()).get(PROTECTED);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ user: { email: 'dev@example.org' } });
    } finally {
      await app.close();
    }
  });

  it('stays closed in development without DEV_ACCESS_EMAIL', async () => {
    const app = await createTestApp(
      devEnv({ DEV_ACCESS_EMAIL: undefined }),
      createLocalJWKSet({ keys: [key.publicJwk] }),
    );
    try {
      await request(app.getHttpServer()).get(PROTECTED).expect(403);
    } finally {
      await app.close();
    }
  });

  it('refuses a request carrying a Cloudflare proxy header', async () => {
    const app = await createTestApp(devEnv(), createLocalJWKSet({ keys: [key.publicJwk] }));
    try {
      await request(app.getHttpServer())
        .get(PROTECTED)
        .set('cf-connecting-ip', '203.0.113.9')
        .expect(403);
    } finally {
      await app.close();
    }
  });

  // The guard is called directly so the socket address can be faked
  const guardFor = (remoteAddress: string | undefined) => {
    const env = devEnv();
    const guard = new AccessGuard(
      new Reflector(),
      env,
      createLocalJWKSet({ keys: [key.publicJwk] }),
    );
    const context = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ headers: {}, socket: { remoteAddress } }),
      }),
    } as unknown as ExecutionContext;
    return { guard, context };
  };

  it('accepts the loopback addresses', async () => {
    for (const address of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      const { guard, context } = guardFor(address);
      await expect(guard.canActivate(context)).resolves.toBe(true);
    }
  });

  it('rejects any other address', async () => {
    for (const address of ['192.168.1.20', '10.0.0.5', '::ffff:10.0.0.5', '127.0.0.2', undefined]) {
      const { guard, context } = guardFor(address);
      await expect(guard.canActivate(context)).rejects.toMatchObject({
        response: { error: 'forbidden' },
      });
    }
  });
});

// Review Focus 3: Cloudflare rotates its Access signing key
describe('JWKS key rotation', () => {
  let server: Server;
  let url: URL;
  let served: { keys: object[] };
  let app: INestApplication;
  let oldKey: TestKey;
  let newKey: TestKey;
  let fetches = 0;

  beforeAll(async () => {
    oldKey = await makeKey('kid-old');
    newKey = await makeKey('kid-new');
    served = { keys: [oldKey.publicJwk] };
    server = createServer((_req, res) => {
      fetches += 1;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(served));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = new URL(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/cdn-cgi/access/certs`,
    );
    // cooldownDuration 0 so the test does not wait out jose's 30s refetch throttle
    app = await createTestApp(testEnv(), createAccessJwks(url, { cooldownDuration: 0 }));
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('verifies a token from a rotated key once the JWKS is fetched again, without a restart', async () => {
    const srv = app.getHttpServer();
    const oldToken = await mintToken(oldKey);
    expect((await request(srv).get(PROTECTED).set(HEADER, oldToken)).status).toBe(200);

    const newToken = await mintToken(newKey);
    // Before the rotation the new kid is unknown
    await request(srv).get(PROTECTED).set(HEADER, newToken).expect(403);

    // Cloudflare publishes the new key alongside the old one, then retires the old one
    served = { keys: [oldKey.publicJwk, newKey.publicJwk] };
    const before = fetches;
    expect((await request(srv).get(PROTECTED).set(HEADER, newToken)).status).toBe(200);
    expect(fetches).toBeGreaterThan(before);

    served = { keys: [newKey.publicJwk] };
    expect((await request(srv).get(PROTECTED).set(HEADER, newToken)).status).toBe(200);
  });

  it('rejects a token from a key Cloudflare has retired once the JWKS is refreshed', async () => {
    const srv = app.getHttpServer();
    served = { keys: [newKey.publicJwk] };
    // An unknown kid forces the refetch, which drops the retired key from the cache
    const stranger = await makeKey('kid-unknown');
    await request(srv)
      .get(PROTECTED)
      .set(HEADER, await mintToken(stranger))
      .expect(403);
    const retired = await mintToken(oldKey);
    await request(srv).get(PROTECTED).set(HEADER, retired).expect(403);
  });
});

describe('Access JWKS defaults', () => {
  it('points at the team domain certs endpoint', () => {
    expect(accessCertsUrl(TEAM_DOMAIN).href).toBe(
      'https://team.cloudflareaccess.com/cdn-cgi/access/certs',
    );
  });
});
