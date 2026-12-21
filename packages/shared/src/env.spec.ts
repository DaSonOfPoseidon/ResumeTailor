import { loadEnv } from './env.js';

const validEnv = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgres://rt_app:k3Jx9QvLm2Zp7RtWn4Yb8Hd1Fs@db:5432/rt',
  APP_ORIGIN: 'https://resumetailor.test',
  CF_ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
  CF_ACCESS_AUD: 'aud-tag',
  ALLOWED_EMAILS: 'a@x.com',
};

describe('loadEnv', () => {
  it('rejects a default-looking password inside DATABASE_URL', () => {
    expect(() =>
      loadEnv({ ...validEnv, DATABASE_URL: 'postgres://rt_app:change-me-in-production-xx@db/rt' }),
    ).toThrow(/DATABASE_URL/);
  });

  it('rejects a password shorter than 24 chars', () => {
    expect(() => loadEnv({ ...validEnv, DATABASE_URL: 'postgres://rt_app:short@db/rt' })).toThrow(
      /24/,
    );
  });

  it('refuses DEV_ACCESS_EMAIL in production', () => {
    expect(() =>
      loadEnv({ ...validEnv, NODE_ENV: 'production', DEV_ACCESS_EMAIL: 'a@b.c' }),
    ).toThrow(/DEV_ACCESS_EMAIL/);
  });

  it('splits ALLOWED_EMAILS and lowercases them', () => {
    expect(loadEnv({ ...validEnv, ALLOWED_EMAILS: 'A@x.com, b@y.com' }).ALLOWED_EMAILS).toEqual([
      'a@x.com',
      'b@y.com',
    ]);
  });

  it('reports a malformed DATABASE_URL as an error, not a crash', () => {
    expect(() => loadEnv({ ...validEnv, DATABASE_URL: 'x' })).toThrow(/DATABASE_URL/);
  });

  it.each(['localhost:4200', 'ftp://resumetailor.test', 'file:///srv'])(
    'refuses %s as APP_ORIGIN: no browser sends it as an http origin',
    (origin) => {
      expect(() => loadEnv({ ...validEnv, APP_ORIGIN: origin })).toThrow(/APP_ORIGIN/);
    },
  );

  it.each(['https://team.cloudflareaccess.com', 'team.cloudflareaccess.com/', 'team', 'a b.com'])(
    'refuses %j as the Access team domain: it must be a bare host name',
    (domain) => {
      expect(() => loadEnv({ ...validEnv, CF_ACCESS_TEAM_DOMAIN: domain })).toThrow(
        /CF_ACCESS_TEAM_DOMAIN/,
      );
    },
  );

  it('lower-cases the Access team domain, which is compared with the issuer of each token', () => {
    const env = loadEnv({ ...validEnv, CF_ACCESS_TEAM_DOMAIN: 'MyTeam.cloudflareaccess.com' });
    expect(env.CF_ACCESS_TEAM_DOMAIN).toBe('myteam.cloudflareaccess.com');
  });

  it('names every invalid key in one error', () => {
    expect.assertions(2);
    try {
      loadEnv({ NODE_ENV: 'development' });
    } catch (error) {
      expect((error as Error).message).toContain('DATABASE_URL');
      expect((error as Error).message).toContain('APP_ORIGIN');
    }
  });

  it('defaults PORT to 3000 and treats empty provider keys as unset', () => {
    const env = loadEnv({ ...validEnv, ANTHROPIC_API_KEY: '', DEV_ACCESS_EMAIL: '' });
    expect(env.PORT).toBe(3000);
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.DEV_ACCESS_EMAIL).toBeUndefined();
  });

  it('matches known defaults case-insensitively as a substring', () => {
    expect(() =>
      loadEnv({
        ...validEnv,
        DATABASE_URL: 'postgres://rt_app:xxxxxxxxxxxxxxxxxxPassWordxxxxxx@db/rt',
      }),
    ).toThrow(/DATABASE_URL/);
  });
});
