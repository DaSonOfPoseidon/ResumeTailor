import { loadEnv, type Env } from '../../src/config/env.js';

export const TEAM_DOMAIN = 'team.cloudflareaccess.com';
export const AUD = 'test-aud-tag';
export const APP_ORIGIN = 'https://resumetailor.example.org';

// A throwaway, well-formed environment; the password passes the forbidden-default check
export function testEnv(overrides: Record<string, string | undefined> = {}): Env {
  return loadEnv({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://rt_app:Zq7vK2mXp9LdR4tYb8NcW3hJ@localhost:5432/resumetailor',
    APP_ORIGIN,
    CF_ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
    CF_ACCESS_AUD: AUD,
    ALLOWED_EMAILS: 'Owner@Example.org',
    ...overrides,
  });
}
